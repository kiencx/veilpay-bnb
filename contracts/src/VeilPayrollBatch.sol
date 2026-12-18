// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint64, euint128, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/// @notice Confidential payroll for one to three recipients per employer and month.
/// @dev Addresses, periods, attempts and handles are public. The trusted token must return
/// the actual amount moved (at most the request) and grant this contract transient access.
contract VeilPayrollBatch is ZamaBscConfig, ReentrancyGuardTransient {
    address public constant BSC_TESTNET_CUSDC = 0xbD875FBC6048461f703691793049Da082CeF9e78;
    uint256 public constant MAX_RECIPIENTS = 3;
    IERC7984 public immutable token;

    struct Entry {
        euint64 salary;
        euint64 paid;
    }

    struct EncryptedSummary {
        euint64 budget;
        euint128 totalSalary;
        euint128 totalPaid;
        ebool budgetValid;
    }

    struct Run {
        address[] recipients;
        bool settlementStarted;
        ebool allPositive;
        EncryptedSummary summary;
        mapping(address recipient => Entry) entries;
    }

    mapping(address employer => mapping(uint32 period => Run)) private runs;
    // Persistent ACL grants cannot be revoked. Never assign an input to a second role or run.
    mapping(bytes32 handle => bool) private usedInputs;

    error InvalidNetworkOrToken();
    error InvalidPeriod();
    error DuplicateRun();
    error MissingRun();
    error RunLocked();
    error InvalidBatchSize();
    error LengthMismatch();
    error InvalidRecipient();
    error DuplicateRecipient();
    error MissingProof();
    error ReusedInput();

    event RunCreated(address indexed employer, uint32 indexed period);
    event DraftUpdated(address indexed employer, uint32 indexed period);
    event BudgetSubmitted(address indexed employer, uint32 indexed period);
    event EntryLocked(address indexed employer, uint32 indexed period, address indexed recipient);
    event SettlementAttempted(
        address indexed employer, uint32 indexed period, address indexed recipient, euint64 actual
    );

    constructor(IERC7984 token_) {
        if (block.chainid != 31337 && (block.chainid != 97 || address(token_) != BSC_TESTNET_CUSDC)) {
            revert InvalidNetworkOrToken();
        }
        if (address(token_).code.length == 0) revert InvalidNetworkOrToken();
        token = token_;
    }

    /// @notice Provide fresh uint64 salary and budget handles from one proof for this contract and caller.
    function createRun(
        uint32 period,
        address[] calldata recipients,
        externalEuint64[] calldata salaries,
        externalEuint64 budget,
        bytes calldata proof
    ) external nonReentrant {
        if (period < 100001 || period > 999912 || period % 100 == 0 || period % 100 > 12) {
            revert InvalidPeriod();
        }
        Run storage run = runs[msg.sender][period];
        if (run.recipients.length != 0) revert DuplicateRun();
        _writeDraft(run, recipients, salaries, budget, proof);
        emit RunCreated(msg.sender, period);
    }

    /// @notice Replace all draft inputs before the first non-reverting settlement attempt.
    function updateDraft(
        uint32 period,
        address[] calldata recipients,
        externalEuint64[] calldata salaries,
        externalEuint64 budget,
        bytes calldata proof
    ) external nonReentrant {
        Run storage run = _ownedRun(period);
        if (run.settlementStarted) revert RunLocked();
        for (uint256 i; i < run.recipients.length; ++i) {
            delete run.entries[run.recipients[i]];
        }
        _writeDraft(run, recipients, salaries, budget, proof);
        emit DraftUpdated(msg.sender, period);
    }

    /// @notice Submit an absolute cap. A lower proposal leaves the encrypted budget unchanged in value.
    function increaseBudget(uint32 period, externalEuint64 proposedBudget, bytes calldata proof) external nonReentrant {
        Run storage run = _ownedRun(period);
        _setBudget(run, FHE.max(run.summary.budget, _input(proposedBudget, proof)));
        emit BudgetSubmitted(msg.sender, period);
    }

    /// @notice Settle any nonempty subset in order. Retry by calling again with the same or another subset.
    /// @dev Validate every salary and decrypt the budget guard before settling. A zero salary or a sum above
    /// uint64 permanently blocks the whole run once locked, even if the budget is raised to its maximum.
    /// Even a zero transfer locks the full roster. A revert rolls back the entire attempt.
    function settle(uint32 period, address[] calldata recipients)
        external
        nonReentrant
        returns (euint64[] memory actuals)
    {
        Run storage run = _ownedRun(period);
        _validateRecipients(recipients);
        for (uint256 i; i < recipients.length; ++i) {
            if (!FHE.isInitialized(run.entries[recipients[i]].salary)) revert InvalidRecipient();
        }
        if (!run.settlementStarted) {
            run.settlementStarted = true;
            // Draft recipients may change. Grant access only once all obligations are immutable.
            for (uint256 i; i < run.recipients.length; ++i) {
                address recipient = run.recipients[i];
                Entry storage entry = run.entries[recipient];
                FHE.allow(entry.salary, recipient);
                FHE.allow(entry.paid, recipient);
                emit EntryLocked(msg.sender, period, recipient);
            }
        }

        actuals = new euint64[](recipients.length);
        euint128 totalPaid = run.summary.totalPaid;
        for (uint256 i; i < recipients.length; ++i) {
            address recipient = recipients[i];
            Entry storage entry = run.entries[recipient];
            euint64 requested = FHE.select(run.summary.budgetValid, FHE.sub(entry.salary, entry.paid), FHE.asEuint64(0));
            FHE.allowTransient(requested, address(token));
            euint64 actual = token.confidentialTransferFrom(msg.sender, recipient, requested);
            actuals[i] = actual;
            _grantEmployer(actual);
            FHE.allow(actual, recipient);
            entry.paid = FHE.add(entry.paid, actual);
            _grantEmployer(entry.paid);
            FHE.allow(entry.paid, recipient);
            totalPaid = FHE.add(totalPaid, actual);
            emit SettlementAttempted(msg.sender, period, recipient, actual);
        }
        run.summary.totalPaid = totalPaid;
        _grantEmployer(totalPaid);
    }

    function getRun(address employer, uint32 period)
        external
        view
        returns (address[] memory recipients, bool settlementStarted)
    {
        Run storage run = runs[employer][period];
        return (run.recipients, run.settlementStarted);
    }

    function getEntry(address employer, uint32 period, address recipient) external view returns (Entry memory) {
        return runs[employer][period].entries[recipient];
    }

    function getEncryptedSummary(address employer, uint32 period) external view returns (EncryptedSummary memory) {
        return runs[employer][period].summary;
    }

    function _ownedRun(uint32 period) private view returns (Run storage run) {
        run = runs[msg.sender][period];
        if (run.recipients.length == 0) revert MissingRun();
    }

    function _validateRecipients(address[] calldata recipients) private view {
        if (recipients.length == 0 || recipients.length > MAX_RECIPIENTS) revert InvalidBatchSize();
        for (uint256 i; i < recipients.length; ++i) {
            address recipient = recipients[i];
            if (
                recipient == address(0) || recipient == msg.sender || recipient == address(this)
                    || recipient == address(token)
            ) {
                revert InvalidRecipient();
            }
            for (uint256 j; j < i; ++j) {
                if (recipient == recipients[j]) revert DuplicateRecipient();
            }
        }
    }

    function _writeDraft(
        Run storage run,
        address[] calldata recipients,
        externalEuint64[] calldata salaries,
        externalEuint64 budget,
        bytes calldata proof
    ) private {
        _validateRecipients(recipients);
        if (salaries.length != recipients.length) revert LengthMismatch();
        run.recipients = recipients;
        euint128 totalSalary = FHE.asEuint128(0);
        ebool allPositive = FHE.asEbool(true);
        for (uint256 i; i < recipients.length; ++i) {
            euint64 salary = _input(salaries[i], proof);
            // Derive per-entry zeros, avoiding a shared handle with grants to every employee.
            euint64 paid = FHE.sub(salary, salary);
            run.entries[recipients[i]] = Entry(salary, paid);
            _grantEmployer(salary);
            _grantEmployer(paid);
            totalSalary = FHE.add(totalSalary, salary);
            allPositive = FHE.and(allPositive, FHE.gt(salary, 0));
        }
        run.allPositive = allPositive;
        FHE.allowThis(allPositive);
        run.summary.totalSalary = totalSalary;
        run.summary.totalPaid = FHE.sub(totalSalary, totalSalary);
        _grantEmployer(totalSalary);
        _grantEmployer(run.summary.totalPaid);
        _setBudget(run, _input(budget, proof));
    }

    function _input(externalEuint64 handle, bytes calldata proof) private returns (euint64) {
        if (proof.length == 0) revert MissingProof();
        bytes32 key = externalEuint64.unwrap(handle);
        if (usedInputs[key]) revert ReusedInput();
        usedInputs[key] = true;
        return FHE.fromExternal(handle, proof);
    }

    function _setBudget(Run storage run, euint64 budget) private {
        run.summary.budget = budget;
        _grantEmployer(budget);
        ebool valid = FHE.and(run.allPositive, FHE.le(run.summary.totalSalary, budget));
        run.summary.budgetValid = valid;
        FHE.allowThis(valid);
        FHE.allow(valid, msg.sender);
    }

    function _grantEmployer(euint64 amount) private {
        FHE.allowThis(amount);
        FHE.allow(amount, msg.sender);
    }

    function _grantEmployer(euint128 amount) private {
        FHE.allowThis(amount);
        FHE.allow(amount, msg.sender);
    }
}
