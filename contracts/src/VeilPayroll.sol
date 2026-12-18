// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/// @notice Phase 0 single-recipient payroll. Employer, period, recipient and attempts are public.
/// @dev The approved token must return the actual amount moved, at most the requested amount.
contract VeilPayroll is ZamaBscConfig, ReentrancyGuardTransient {
    address public constant BSC_TESTNET_CUSDC = 0xbD875FBC6048461f703691793049Da082CeF9e78;
    IERC7984 public immutable token;

    struct Entry {
        euint64 salary;
        euint64 paid;
    }

    mapping(address employer => mapping(uint32 period => mapping(address recipient => Entry))) private entries;

    error InvalidNetworkOrToken();
    error InvalidPeriod();
    error InvalidRecipient();
    error MissingProof();
    error DuplicateEntry();
    error MissingEntry();

    /// @dev A successful transaction can move zero tokens. Decrypt the result before reporting payment.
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

    /// @notice Create one immutable salary and try to settle it. The token operator must be enabled first.
    function pay(uint32 period, address recipient, externalEuint64 salary, bytes calldata proof)
        external
        nonReentrant
        returns (euint64 actual)
    {
        if (period < 100001 || period > 999912 || period % 100 == 0 || period % 100 > 12) {
            revert InvalidPeriod();
        }
        if (recipient == address(0) || recipient == msg.sender || recipient == address(this)) {
            revert InvalidRecipient();
        }
        if (proof.length == 0) revert MissingProof();

        Entry storage entry = entries[msg.sender][period][recipient];
        if (FHE.isInitialized(entry.salary)) revert DuplicateEntry();

        entry.salary = FHE.fromExternal(salary, proof);
        _grant(entry.salary, recipient);
        return _settle(period, recipient, entry);
    }

    /// @notice Retries are scoped to the caller and can request only the encrypted outstanding amount.
    function retry(uint32 period, address recipient) external nonReentrant returns (euint64 actual) {
        Entry storage entry = entries[msg.sender][period][recipient];
        if (!FHE.isInitialized(entry.salary)) revert MissingEntry();
        return _settle(period, recipient, entry);
    }

    function getEntry(address employer, uint32 period, address recipient) external view returns (Entry memory) {
        return entries[employer][period][recipient];
    }

    function _settle(uint32 period, address recipient, Entry storage entry) private returns (euint64 actual) {
        // A new entry has a zero (uninitialized) handle. FHE arithmetic treats it as encrypted zero.
        euint64 remaining = FHE.sub(entry.salary, entry.paid);
        FHE.allowTransient(remaining, address(token));
        actual = token.confidentialTransferFrom(msg.sender, recipient, remaining);
        _grant(actual, recipient);
        entry.paid = FHE.add(entry.paid, actual);
        _grant(entry.paid, recipient);
        emit SettlementAttempted(msg.sender, period, recipient, actual);
    }

    function _grant(euint64 amount, address recipient) private {
        FHE.allowThis(amount);
        FHE.allow(amount, msg.sender);
        FHE.allow(amount, recipient);
    }
}
