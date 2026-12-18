// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {IACL} from "@fhevm/forge/interfaces/IACL.sol";
import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig, ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {VeilPayroll} from "../src/VeilPayroll.sol";

/// @dev Local fixture only. Use OpenZeppelin's transfer and operator implementations unmodified.
contract LocalUSDC is ERC7984, ZamaBscConfig {
    constructor() ERC7984("Local confidential USDC", "cUSDC", "") {}

    function mint(address holder, uint64 amount) external {
        _mint(holder, FHE.asEuint64(amount));
    }
}

contract VeilPayrollTest is TestFhevm {
    uint32 constant PERIOD = 202612;
    uint64 constant UNIT = 1_000_000;
    Account employer;
    Account alice;
    Account bob;
    Account observer;
    LocalUSDC token;
    VeilPayroll payroll;
    IACL acl;

    function setUp() public override {
        super.setUp();
        employer = makeAccount("employer");
        alice = makeAccount("alice");
        bob = makeAccount("bob");
        observer = makeAccount("observer");
        token = new LocalUSDC();
        payroll = new VeilPayroll(token);
        acl = IACL(ZamaConfig.getBscCoprocessorConfig().ACLAddress);
        token.mint(employer.addr, 75 * UNIT);
        vm.prank(employer.addr);
        token.setOperator(address(payroll), uint48(block.timestamp + 1 hours));
    }

    function _pay(address recipient, uint64 salary) internal returns (euint64) {
        (externalEuint64 input, bytes memory proof) = encryptUint64(salary, address(payroll), employer.addr);
        vm.prank(employer.addr);
        return payroll.pay(PERIOD, recipient, input, proof);
    }

    function _retry(address recipient) internal returns (euint64) {
        vm.prank(employer.addr);
        return payroll.retry(PERIOD, recipient);
    }

    function _balance(Account memory owner) internal returns (uint64) {
        return decrypt(token.confidentialBalanceOf(owner.addr), address(token), owner.key);
    }

    function _assertPrivate(euint64 value, uint64 expected) internal {
        assertEq(decrypt(value, address(payroll), employer.key), expected);
        assertEq(decrypt(value, address(payroll), alice.key), expected);
        bytes32 handle = euint64.unwrap(value);
        assertTrue(acl.persistAllowed(handle, address(payroll)));
        assertTrue(acl.persistAllowed(handle, employer.addr));
        assertTrue(acl.persistAllowed(handle, alice.addr));
        assertFalse(acl.isAllowed(handle, bob.addr));
        assertFalse(acl.isAllowed(handle, observer.addr));
        assertFalse(acl.isAllowedForDecryption(handle));
    }

    function testConfidentialPaymentAndReceipt() public {
        euint64 actual = _pay(alice.addr, 40 * UNIT);
        _pay(bob.addr, 35 * UNIT);
        VeilPayroll.Entry memory entry = payroll.getEntry(employer.addr, PERIOD, alice.addr);
        _assertPrivate(entry.salary, 40 * UNIT);
        _assertPrivate(entry.paid, 40 * UNIT);
        _assertPrivate(actual, 40 * UNIT);
        assertEq(_balance(alice), 40 * UNIT);
        assertEq(_balance(bob), 35 * UNIT);
        assertEq(_balance(employer), 0);
    }

    // Use an external frame to catch the simulated KMS rejection itself.
    function userDecrypt(euint64 value, uint256 key) external returns (uint64) {
        return decrypt(value, address(payroll), key);
    }

    function testOtherEmployeeAndObserverCannotDecrypt() public {
        _pay(alice.addr, 40 * UNIT);
        _pay(bob.addr, 35 * UNIT);
        VeilPayroll.Entry memory entry = payroll.getEntry(employer.addr, PERIOD, alice.addr);
        vm.expectRevert(
            abi.encodeWithSignature(
                "CleartextErrorUserNotAuthorizedForDecrypt(bytes32,address)", euint64.unwrap(entry.salary), bob.addr
            )
        );
        this.userDecrypt(entry.salary, bob.key);
        vm.expectRevert(
            abi.encodeWithSignature(
                "CleartextErrorUserNotAuthorizedForDecrypt(bytes32,address)", euint64.unwrap(entry.paid), observer.addr
            )
        );
        this.userDecrypt(entry.paid, observer.key);
    }

    function testOnlyOfficialTokenOnBscTestnetAndNoMainnet() public {
        vm.chainId(97);
        vm.expectRevert(VeilPayroll.InvalidNetworkOrToken.selector);
        new VeilPayroll(token);
        vm.chainId(56);
        vm.expectRevert(VeilPayroll.InvalidNetworkOrToken.selector);
        new VeilPayroll(token);
    }

    /// forge-config: default.fuzz.runs = 32
    function testFuzzReplayingFundedPaymentPreservesBalances(uint64 rawSalary) public {
        uint64 salary = uint64(bound(rawSalary, 1, 35 * UNIT));
        _pay(alice.addr, salary);
        _retry(alice.addr);
        assertEq(_balance(alice), salary);
        assertEq(_balance(employer), 75 * UNIT - salary);
    }

    function testShortfallTopUpAndRetryCannotDoublePay() public {
        _pay(bob.addr, 65 * UNIT);
        euint64 first = _pay(alice.addr, 25 * UNIT);
        _assertPrivate(first, 0);
        _assertPrivate(payroll.getEntry(employer.addr, PERIOD, alice.addr).paid, 0);
        assertEq(_balance(employer), 10 * UNIT);
        token.mint(employer.addr, 75 * UNIT);
        _assertPrivate(_retry(alice.addr), 25 * UNIT);
        _assertPrivate(_retry(alice.addr), 0);
        _assertPrivate(payroll.getEntry(employer.addr, PERIOD, alice.addr).paid, 25 * UNIT);
        assertEq(_balance(alice), 25 * UNIT);
        assertEq(_balance(employer), 60 * UNIT);
    }

    function testRejectDuplicateEvenWithNewInput() public {
        _pay(alice.addr, 20 * UNIT);
        (externalEuint64 input, bytes memory proof) = encryptUint64(30 * UNIT, address(payroll), employer.addr);
        vm.expectRevert(VeilPayroll.DuplicateEntry.selector);
        vm.prank(employer.addr);
        payroll.pay(PERIOD, alice.addr, input, proof);
        assertEq(_balance(alice), 20 * UNIT);
    }

    function testUnauthorizedRetry() public {
        _pay(alice.addr, 100 * UNIT);
        vm.expectRevert(VeilPayroll.MissingEntry.selector);
        vm.prank(observer.addr);
        payroll.retry(PERIOD, alice.addr);
    }

    function testExpiredOperatorRevertsAndRollsBackEntry() public {
        vm.warp(block.timestamp + 1 hours + 1);
        (externalEuint64 input, bytes memory proof) = encryptUint64(20 * UNIT, address(payroll), employer.addr);
        vm.expectRevert(
            abi.encodeWithSelector(ERC7984.ERC7984UnauthorizedSpender.selector, employer.addr, address(payroll))
        );
        vm.prank(employer.addr);
        payroll.pay(PERIOD, alice.addr, input, proof);
        assertEq(euint64.unwrap(payroll.getEntry(employer.addr, PERIOD, alice.addr).salary), bytes32(0));
        assertEq(_balance(employer), 75 * UNIT);
    }

    function testProofMustBelongToCallerAndContract() public {
        (externalEuint64 input, bytes memory proof) = encryptUint64(1, address(payroll), observer.addr);
        vm.expectRevert();
        vm.prank(employer.addr);
        payroll.pay(PERIOD, alice.addr, input, proof);

        (input, proof) = encryptUint64(1, address(token), employer.addr);
        vm.expectRevert();
        vm.prank(employer.addr);
        payroll.pay(PERIOD, alice.addr, input, proof);

        vm.expectRevert(VeilPayroll.MissingProof.selector);
        vm.prank(employer.addr);
        payroll.pay(PERIOD, alice.addr, input, "");
    }

    function testRejectBadPeriodAndRecipients() public {
        (externalEuint64 input, bytes memory proof) = encryptUint64(1, address(payroll), employer.addr);
        vm.startPrank(employer.addr);
        vm.expectRevert(VeilPayroll.InvalidPeriod.selector);
        payroll.pay(202613, alice.addr, input, proof);
        vm.expectRevert(VeilPayroll.InvalidPeriod.selector);
        payroll.pay(202600, alice.addr, input, proof);
        vm.expectRevert(VeilPayroll.InvalidRecipient.selector);
        payroll.pay(PERIOD, address(0), input, proof);
        vm.expectRevert(VeilPayroll.InvalidRecipient.selector);
        payroll.pay(PERIOD, employer.addr, input, proof);
        vm.expectRevert(VeilPayroll.InvalidRecipient.selector);
        payroll.pay(PERIOD, address(payroll), input, proof);
        vm.stopPrank();
    }
}
