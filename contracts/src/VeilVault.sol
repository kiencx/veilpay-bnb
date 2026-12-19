// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64, externalEuint64, euint128, ebool} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/// @notice One employer-funded account. No transferFrom, operator grant, proxy or shared balance.
contract VeilVault is ZamaBscConfig, ReentrancyGuardTransient {
    IERC7984 public immutable token;
    address public immutable employer;
    address public immutable registry = msg.sender;
    uint32 public immutable period;
    bool public closed;
    euint64 public snapshotSource;
    euint64 public snapshotValue;

    error Unauthorized();
    error InvalidState();
    error InvalidConfiguration();
    event Closed();
    event Swept(euint64 actual);

    constructor(IERC7984 asset, address owner, uint32 month) {
        if (owner == address(0) || month < 100001 || month > 999912 || month % 100 == 0 || month % 100 > 12) {
            revert InvalidConfiguration();
        }
        validateAsset(asset);
        token = asset;
        employer = owner;
        period = month;
    }

    uint256 public constant MAX_GROUP = 3;
    uint256 public constant MAX_ROSTER = 100;
    uint256 public epoch;
    bool public finalized;
    euint128 public totalSalary;
    euint128 public totalPaid;
    euint64 public budget;
    ebool public valid;
    ebool private positive;

    struct Entry {
        euint64 salary;
        euint64 paid;
        bool attempted;
    }
    mapping(uint256 => address[]) private roster;
    mapping(uint256 => mapping(address => Entry)) private entries;
    mapping(bytes32 => bool) private used;

    error InvalidGroup();
    error InvalidRecipient();
    error InvalidInput();
    event Appended(uint256 indexed epoch, uint256 count);
    event Reset(uint256 epoch);
    event Sealed(uint256 count);
    event BudgetUpdated();
    event Attempt(address indexed recipient, euint64 actual);

    function count() public view returns (uint256) {
        return roster[epoch].length;
    }

    function recipientAt(uint256 index) external view returns (address) {
        return roster[epoch][index];
    }

    function entry(address who) external view returns (Entry memory) {
        return entries[epoch][who];
    }

    function _draft(uint256 revision, uint256 offset) private view {
        if (closed || finalized || revision != epoch || count() != offset) revert InvalidState();
    }

    function reset(uint256 revision, uint256 offset) external onlyEmployer nonReentrant {
        _draft(revision, offset);
        ++epoch;
        totalSalary = euint128.wrap(bytes32(0));
        positive = ebool.wrap(bytes32(0));
        emit Reset(epoch);
    }

    function _input(externalEuint64 value, bytes calldata proof) private returns (euint64) {
        bytes32 h = externalEuint64.unwrap(value);
        if (proof.length == 0 || used[h]) revert InvalidInput();
        used[h] = true;
        return FHE.fromExternal(value, proof);
    }

    function append(
        uint256 revision,
        uint256 offset,
        address[] calldata people,
        externalEuint64[] calldata amounts,
        bytes calldata proof
    ) external onlyEmployer nonReentrant {
        _draft(revision, offset);
        if (
            people.length == 0 || people.length > MAX_GROUP || people.length != amounts.length
                || offset + people.length > MAX_ROSTER
        ) revert InvalidGroup();
        euint128 sum = offset == 0 ? FHE.asEuint128(0) : totalSalary;
        ebool ok = offset == 0 ? FHE.asEbool(true) : positive;
        for (uint256 i; i < people.length; ++i) {
            address who = people[i];
            Entry storage row = entries[epoch][who];
            if (
                who == address(0) || who == employer || who == registry || who == address(this) || who == address(token)
                    || FHE.isInitialized(row.salary)
            ) revert InvalidRecipient();
            roster[epoch].push(who);
            euint64 salary = _input(amounts[i], proof);
            row.salary = salary;
            row.paid = FHE.sub(salary, salary);
            FHE.allowThis(salary);
            FHE.allow(salary, employer);
            FHE.allowThis(row.paid);
            FHE.allow(row.paid, employer);
            sum = FHE.add(sum, salary);
            ok = FHE.and(ok, FHE.gt(salary, 0));
        }
        totalSalary = sum;
        positive = ok;
        FHE.allowThis(sum);
        FHE.allow(sum, employer);
        FHE.allowThis(ok);
        emit Appended(epoch, count());
    }

    function seal(uint256 revision, uint256 expectedCount, externalEuint64 cap, bytes calldata proof)
        external
        onlyEmployer
        nonReentrant
    {
        _draft(revision, expectedCount);
        if (expectedCount == 0) revert InvalidGroup();
        finalized = true;
        totalPaid = FHE.sub(totalSalary, totalSalary);
        FHE.allowThis(totalPaid);
        FHE.allow(totalPaid, employer);
        _updateBudget(_input(cap, proof));
        emit Sealed(expectedCount);
    }

    function raiseBudget(externalEuint64 cap, bytes calldata proof) external onlyEmployer nonReentrant {
        if (!finalized || closed) revert InvalidState();
        _updateBudget(FHE.max(budget, _input(cap, proof)));
    }

    function _updateBudget(euint64 amount) private {
        budget = amount;
        FHE.allowThis(amount);
        FHE.allow(amount, employer);
        valid = FHE.and(positive, FHE.le(totalSalary, amount));
        FHE.allowThis(valid);
        FHE.allow(valid, employer);
        emit BudgetUpdated();
    }

    /// @notice Retry any subset. Only the token's return value advances the cumulative amount.
    function settle(address[] calldata people) external onlyEmployer nonReentrant {
        if (!finalized || closed) revert InvalidState();
        if (people.length == 0 || people.length > MAX_GROUP) revert InvalidGroup();
        euint128 sum = totalPaid;
        for (uint256 i; i < people.length; ++i) {
            address who = people[i];
            Entry storage row = entries[epoch][who];
            if (!FHE.isInitialized(row.salary)) revert InvalidRecipient();
            for (uint256 j; j < i; ++j) {
                if (people[j] == who) revert InvalidRecipient();
            }
            if (!row.attempted) {
                row.attempted = true;
                FHE.allow(row.salary, who);
            }
            euint64 amount = FHE.select(valid, FHE.sub(row.salary, row.paid), FHE.asEuint64(0));
            euint64 actual = _send(who, amount);
            row.paid = FHE.add(row.paid, actual);
            FHE.allowThis(row.paid);
            FHE.allow(row.paid, employer);
            FHE.allow(row.paid, who);
            sum = FHE.add(sum, actual);
            emit Attempt(who, actual);
        }
        totalPaid = sum;
        FHE.allowThis(sum);
        FHE.allow(sum, employer);
    }

    modifier onlyEmployer() {
        if (msg.sender != employer) revert Unauthorized();
        _;
    }

    /// @dev Compare snapshotSource to token.confidentialBalanceOf before and after decryption.
    function snapshot() external onlyEmployer nonReentrant {
        euint64 balance = token.confidentialBalanceOf(address(this));
        if (!FHE.isInitialized(balance)) revert InvalidState();
        snapshotSource = balance;
        snapshotValue = FHE.add(balance, uint64(0));
        FHE.allowThis(snapshotValue);
        FHE.allow(snapshotValue, employer);
    }

    function close() external onlyEmployer nonReentrant {
        if (closed) revert InvalidState();
        closed = true;
        emit Closed();
    }

    /// @notice Recover residual and late deposits. Only the registered employer can receive them.
    function sweep() external onlyEmployer nonReentrant {
        if (!closed) revert InvalidState();
        euint64 balance = token.confidentialBalanceOf(address(this));
        if (!FHE.isInitialized(balance)) revert InvalidState();
        euint64 actual = _send(employer, balance);
        emit Swept(actual);
    }

    function _send(address to, euint64 amount) internal returns (euint64 actual) {
        FHE.allowTransient(amount, address(token));
        actual = token.confidentialTransfer(to, amount);
        FHE.allowThis(actual);
        FHE.allow(actual, employer);
    }
}

contract VeilRegistry {
    IERC7984 public immutable token;
    mapping(address => mapping(uint32 => VeilVault)) public vaults;
    event Created(address indexed employer, uint32 indexed period, address indexed vault);
    error DuplicatePeriod();

    constructor(IERC7984 asset) {
        validateAsset(asset);
        token = asset;
    }

    function create(uint32 period) external returns (VeilVault vault) {
        if (address(vaults[msg.sender][period]) != address(0)) revert DuplicatePeriod();
        vault = new VeilVault(token, msg.sender, period);
        vaults[msg.sender][period] = vault;
        emit Created(msg.sender, period, address(vault));
    }
}

function validateAsset(IERC7984 asset) view {
    if (
        address(asset).code.length == 0
            || (block.chainid != 31337
                && (block.chainid != 97 || address(asset) != 0xbD875FBC6048461f703691793049Da082CeF9e78))
    ) revert VeilVault.InvalidConfiguration();
}
