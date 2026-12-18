// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {TestFhevm, EncryptedInput, TypedValue} from "@fhevm/forge/TestFhevm.sol";
import {IACL} from "@fhevm/forge/interfaces/IACL.sol";
import {FHE, ebool, euint64, euint128, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {LocalUSDC} from "./VeilPayroll.t.sol";
import {VeilPayrollBatch} from "../src/VeilPayrollBatch.sol";

/// @dev Simulates a token returning a nonzero partial transfer. The standard fixture pays all or zero.
contract CappedUSDC is LocalUSDC {
    function _update(address from, address to, euint64 amount) internal override returns (euint64) {
        if (from != address(0) && to != address(0)) amount = FHE.min(amount, uint64(10_000_000));
        return super._update(from, to, amount);
    }
}

/// Isolate calls to enforce FHE limits and clear transient grants at each transaction boundary.
/// forge-config: default.isolate = true
contract VeilPayrollBatchTest is TestFhevm {
    uint32 constant PERIOD = 202612;
    uint64 constant UNIT = 1_000_000;

    struct Draft {
        address[] recipients;
        externalEuint64[] salaries;
        externalEuint64 budget;
        bytes proof;
    }

    Account employer;
    Account alice;
    Account bob;
    Account charlie;
    Account observer;
    Account otherEmployer;
    LocalUSDC token;
    VeilPayrollBatch payroll;
    IACL acl;

    function setUp() public override {
        super.setUp();
        employer = makeAccount("employer");
        alice = makeAccount("alice");
        bob = makeAccount("bob");
        charlie = makeAccount("charlie");
        observer = makeAccount("observer");
        otherEmployer = makeAccount("other employer");
        token = new LocalUSDC();
        payroll = new VeilPayrollBatch(token);
        acl = IACL(ZamaConfig.getBscCoprocessorConfig().ACLAddress);
        token.mint(employer.addr, 75 * UNIT);
        vm.prank(employer.addr);
        token.setOperator(address(payroll), uint48(block.timestamp + 1 hours));
    }

    function _draft(uint256 count, uint64[3] memory salaries, uint64 budget, address target, address sender)
        internal
        returns (Draft memory d)
    {
        address[3] memory recipients = [alice.addr, bob.addr, charlie.addr];
        d.recipients = new address[](count);
        d.salaries = new externalEuint64[](count);
        TypedValue[] memory amounts = new TypedValue[](count + 1);
        for (uint256 i; i < count; ++i) {
            d.recipients[i] = recipients[i];
            amounts[i] = tvUint64(salaries[i]);
        }
        amounts[count] = tvUint64(budget);
        EncryptedInput memory input = encryptValues(amounts, target, sender);
        for (uint256 i; i < count; ++i) {
            d.salaries[i] = input.externalEuint64At(i);
        }
        d.budget = input.externalEuint64At(count);
        d.proof = input.inputProof();
    }

    function _team(uint64 budget) internal returns (Draft memory) {
        return _draft(3, [40 * UNIT, 35 * UNIT, 25 * UNIT], budget, address(payroll), employer.addr);
    }

    function _one(address recipient) internal pure returns (address[] memory recipients) {
        recipients = new address[](1);
        recipients[0] = recipient;
    }

    function _create(Draft memory d) internal {
        vm.prank(employer.addr);
        payroll.createRun(PERIOD, d.recipients, d.salaries, d.budget, d.proof);
    }

    function _update(Draft memory d) internal {
        vm.prank(employer.addr);
        payroll.updateDraft(PERIOD, d.recipients, d.salaries, d.budget, d.proof);
    }

    function _increase(uint64 budget) internal {
        (externalEuint64 input, bytes memory proof) = encryptUint64(budget, address(payroll), employer.addr);
        vm.prank(employer.addr);
        payroll.increaseBudget(PERIOD, input, proof);
    }

    function _settle(address[] memory recipients) internal returns (euint64[] memory) {
        vm.prank(employer.addr);
        return payroll.settle(PERIOD, recipients);
    }

    function _balance(Account memory owner) internal returns (uint64) {
        return decrypt(token.confidentialBalanceOf(owner.addr), address(token), owner.key);
    }

    function _assertSummary(uint64 budget, uint128 salary, uint128 paid, bool valid) internal {
        VeilPayrollBatch.EncryptedSummary memory s = payroll.getEncryptedSummary(employer.addr, PERIOD);
        assertEq(decrypt(s.budget, address(payroll), employer.key), budget);
        assertEq(decrypt(s.totalSalary, address(payroll), employer.key), salary);
        assertEq(decrypt(s.totalPaid, address(payroll), employer.key), paid);
        assertEq(decrypt(s.budgetValid, address(payroll), employer.key), valid);
    }

    function _assertActuals(euint64[] memory actuals, uint64 a, uint64 b, uint64 c) internal {
        assertEq(actuals.length, 3);
        assertEq(decrypt(actuals[0], address(payroll), alice.key), a);
        assertEq(decrypt(actuals[1], address(payroll), bob.key), b);
        assertEq(decrypt(actuals[2], address(payroll), charlie.key), c);
    }

    function testBudgetGuardShortfallTopUpAndFundedRetries() public {
        Draft memory d = _team(99 * UNIT);
        _create(d);
        _assertSummary(99 * UNIT, 100 * UNIT, 0, false);
        _assertActuals(_settle(d.recipients), 0, 0, 0);
        assertEq(_balance(employer), 75 * UNIT);
        _assertSummary(99 * UNIT, 100 * UNIT, 0, false);
        vm.expectRevert(VeilPayrollBatch.RunLocked.selector);
        _update(d);

        _increase(100 * UNIT);
        _assertSummary(100 * UNIT, 100 * UNIT, 0, true);
        _assertActuals(_settle(d.recipients), 40 * UNIT, 35 * UNIT, 0);
        assertEq(_balance(employer), 0);
        _assertSummary(100 * UNIT, 100 * UNIT, 75 * UNIT, true);
        _increase(1);
        _assertSummary(100 * UNIT, 100 * UNIT, 75 * UNIT, true);

        token.mint(employer.addr, 25 * UNIT);
        _assertActuals(_settle(d.recipients), 0, 0, 25 * UNIT);
        _assertSummary(100 * UNIT, 100 * UNIT, 100 * UNIT, true);
        token.mint(employer.addr, 100 * UNIT);
        _assertActuals(_settle(d.recipients), 0, 0, 0);
        _assertActuals(_settle(d.recipients), 0, 0, 0);
        _assertSummary(100 * UNIT, 100 * UNIT, 100 * UNIT, true);
        assertEq(_balance(employer), 100 * UNIT);
        assertEq(_balance(alice), 40 * UNIT);
        assertEq(_balance(bob), 35 * UNIT);
        assertEq(_balance(charlie), 25 * UNIT);
    }

    function testZeroSalaryBlocksWholeRunEvenAfterBudgetIncrease() public {
        Draft memory d = _draft(3, [40 * UNIT, 0, 25 * UNIT], 75 * UNIT, address(payroll), employer.addr);
        _create(d);
        _assertActuals(_settle(d.recipients), 0, 0, 0);
        vm.expectRevert(VeilPayrollBatch.RunLocked.selector);
        _update(d);
        _increase(type(uint64).max);
        _assertSummary(type(uint64).max, 65 * UNIT, 0, false);
        _assertActuals(_settle(d.recipients), 0, 0, 0);
        assertEq(_balance(employer), 75 * UNIT);
    }

    function testNonzeroPartialTransfersAccumulateUntilPaid() public {
        token = new CappedUSDC();
        payroll = new VeilPayrollBatch(token);
        token.mint(employer.addr, 75 * UNIT);
        vm.prank(employer.addr);
        token.setOperator(address(payroll), uint48(block.timestamp + 1 hours));
        Draft memory d = _draft(1, [25 * UNIT, 0, 0], 25 * UNIT, address(payroll), employer.addr);
        _create(d);
        uint64[4] memory attempts = [10 * UNIT, 10 * UNIT, 5 * UNIT, 0];
        uint64 paid;
        for (uint256 i; i < attempts.length; ++i) {
            euint64 actual = _settle(d.recipients)[0];
            assertEq(decrypt(actual, address(payroll), employer.key), attempts[i]);
            paid += attempts[i];
            _assertEntry(alice, 25 * UNIT, paid);
            _assertSummary(25 * UNIT, 25 * UNIT, paid, true);
            assertEq(_balance(alice), paid);
            assertEq(_balance(employer), 75 * UNIT - paid);
        }
    }

    function testWidenBeforeAddingBeyondUint64() public {
        uint64 cap = type(uint64).max;
        Draft memory d = _draft(3, [cap, 1, 1], cap, address(payroll), employer.addr);
        _create(d);
        _assertSummary(cap, uint128(cap) + 2, 0, false);
        _assertActuals(_settle(d.recipients), 0, 0, 0);
        assertEq(_balance(employer), 75 * UNIT);
    }

    function testReplaceDraftThenLockAndPayOverlappingSubsets() public {
        _create(_team(99 * UNIT));
        VeilPayrollBatch.Entry memory initial = payroll.getEntry(employer.addr, PERIOD, alice.addr);
        _assertAcl(euint64.unwrap(initial.salary), address(0));
        Draft memory d = _draft(2, [30 * UNIT, 10 * UNIT, 0], 40 * UNIT, address(payroll), employer.addr);
        d.recipients[0] = charlie.addr;
        _update(d);
        (address[] memory roster, bool started) = payroll.getRun(employer.addr, PERIOD);
        assertEq(roster, d.recipients);
        assertFalse(started);
        assertEq(euint64.unwrap(payroll.getEntry(employer.addr, PERIOD, alice.addr).salary), bytes32(0));
        _assertSummary(40 * UNIT, 40 * UNIT, 0, true);

        _settle(_one(bob.addr));
        (, started) = payroll.getRun(employer.addr, PERIOD);
        assertTrue(started);
        _assertSummary(40 * UNIT, 40 * UNIT, 10 * UNIT, true);
        _assertEntry(charlie, 30 * UNIT, 0);
        _assertEntry(bob, 10 * UNIT, 10 * UNIT);
        _assertAcl(euint64.unwrap(initial.salary), address(0));
        vm.expectRevert(VeilPayrollBatch.RunLocked.selector);
        _update(d);
        _increase(60 * UNIT);
        _assertSummary(60 * UNIT, 40 * UNIT, 10 * UNIT, true);

        _settle(d.recipients);
        _assertEntry(charlie, 30 * UNIT, 30 * UNIT);
        _assertEntry(bob, 10 * UNIT, 10 * UNIT);
        _assertSummary(60 * UNIT, 40 * UNIT, 40 * UNIT, true);
        assertEq(_balance(employer), 35 * UNIT);
        assertEq(_balance(bob), 10 * UNIT);
        assertEq(_balance(charlie), 30 * UNIT);
    }

    function _assertAcl(bytes32 handle, address employee) internal view {
        assertTrue(acl.persistAllowed(handle, address(payroll)));
        assertTrue(acl.persistAllowed(handle, employer.addr));
        assertEq(acl.isAllowed(handle, alice.addr), employee == alice.addr);
        assertEq(acl.isAllowed(handle, bob.addr), employee == bob.addr);
        assertEq(acl.isAllowed(handle, charlie.addr), employee == charlie.addr);
        assertFalse(acl.isAllowed(handle, otherEmployer.addr));
        assertFalse(acl.isAllowed(handle, observer.addr));
        assertFalse(acl.isAllowedForDecryption(handle));
    }

    function _assertEntry(Account memory employee, uint64 salary, uint64 paid) internal {
        VeilPayrollBatch.Entry memory entry = payroll.getEntry(employer.addr, PERIOD, employee.addr);
        _assertAcl(euint64.unwrap(entry.salary), employee.addr);
        _assertAcl(euint64.unwrap(entry.paid), employee.addr);
        assertEq(decrypt(entry.salary, address(payroll), employee.key), salary);
        assertEq(decrypt(entry.paid, address(payroll), employee.key), paid);
        assertEq(decrypt(entry.salary, address(payroll), employer.key), salary);
        assertEq(decrypt(entry.paid, address(payroll), employer.key), paid);
    }

    // An external frame lets us check the simulated KMS error for the exact handle and wallet.
    function userDecrypt(bytes32 handle, uint256 key) external {
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = handle;
        decrypt(handles, address(payroll), key);
    }

    function _assertDenied(bytes32 handle, Account memory account) internal {
        vm.expectRevert(
            abi.encodeWithSignature("CleartextErrorUserNotAuthorizedForDecrypt(bytes32,address)", handle, account.addr)
        );
        this.userDecrypt(handle, account.key);
    }

    function testEmployeeEmployerAndObserverPermissions() public {
        Draft memory d = _team(99 * UNIT);
        _create(d);
        _increase(100 * UNIT);
        euint64[] memory actuals = _settle(d.recipients);
        _assertEntry(alice, 40 * UNIT, 40 * UNIT);
        _assertEntry(bob, 35 * UNIT, 35 * UNIT);
        _assertEntry(charlie, 25 * UNIT, 0);
        for (uint256 i; i < actuals.length; ++i) {
            _assertAcl(euint64.unwrap(actuals[i]), d.recipients[i]);
        }
        VeilPayrollBatch.EncryptedSummary memory s = payroll.getEncryptedSummary(employer.addr, PERIOD);
        _assertAcl(euint64.unwrap(s.budget), address(0));
        _assertAcl(euint128.unwrap(s.totalSalary), address(0));
        _assertAcl(euint128.unwrap(s.totalPaid), address(0));
        _assertAcl(ebool.unwrap(s.budgetValid), address(0));

        VeilPayrollBatch.Entry memory entry = payroll.getEntry(employer.addr, PERIOD, alice.addr);
        _assertDenied(euint64.unwrap(entry.salary), bob);
        _assertDenied(euint64.unwrap(entry.salary), otherEmployer);
        _assertDenied(euint64.unwrap(entry.paid), observer);
        _assertDenied(euint64.unwrap(actuals[0]), charlie);
        _assertDenied(euint64.unwrap(s.budget), alice);
        _assertDenied(euint128.unwrap(s.totalSalary), bob);
        _assertDenied(euint128.unwrap(s.totalPaid), observer);
        _assertDenied(ebool.unwrap(s.budgetValid), charlie);
    }

    function testCallerAndPeriodScopeAndDuplicateProtection() public {
        Draft memory d = _team(100 * UNIT);
        _create(d);
        vm.expectRevert(VeilPayrollBatch.DuplicateRun.selector);
        _create(d);
        vm.startPrank(otherEmployer.addr);
        vm.expectRevert(VeilPayrollBatch.MissingRun.selector);
        payroll.updateDraft(PERIOD, d.recipients, d.salaries, d.budget, d.proof);
        vm.expectRevert(VeilPayrollBatch.MissingRun.selector);
        payroll.increaseBudget(PERIOD, d.budget, d.proof);
        vm.expectRevert(VeilPayrollBatch.MissingRun.selector);
        payroll.settle(PERIOD, d.recipients);
        vm.stopPrank();

        Draft memory other = _draft(1, [10 * UNIT, 0, 0], 10 * UNIT, address(payroll), otherEmployer.addr);
        token.mint(otherEmployer.addr, 10 * UNIT);
        vm.startPrank(otherEmployer.addr);
        token.setOperator(address(payroll), uint48(block.timestamp + 1 hours));
        payroll.createRun(PERIOD, other.recipients, other.salaries, other.budget, other.proof);
        payroll.settle(PERIOD, other.recipients);
        vm.stopPrank();
        assertEq(_balance(otherEmployer), 0);
        assertEq(_balance(alice), 10 * UNIT);
        assertEq(_balance(employer), 75 * UNIT);
        _assertSummary(100 * UNIT, 100 * UNIT, 0, true);

        Draft memory next = _draft(1, [5 * UNIT, 0, 0], 5 * UNIT, address(payroll), employer.addr);
        vm.startPrank(employer.addr);
        payroll.createRun(202701, next.recipients, next.salaries, next.budget, next.proof);
        payroll.settle(202701, next.recipients);
        vm.stopPrank();
        assertEq(_balance(employer), 70 * UNIT);
        assertEq(_balance(alice), 15 * UNIT);
        _assertSummary(100 * UNIT, 100 * UNIT, 0, true);
    }

    function testInvalidPeriodsSizesAndRecipients() public {
        Draft memory d = _team(100 * UNIT);
        uint32[4] memory periods = [uint32(99912), 202600, 202613, 1000001];
        vm.startPrank(employer.addr);
        for (uint256 i; i < periods.length; ++i) {
            vm.expectRevert(VeilPayrollBatch.InvalidPeriod.selector);
            payroll.createRun(periods[i], d.recipients, d.salaries, d.budget, d.proof);
        }
        vm.expectRevert(VeilPayrollBatch.InvalidBatchSize.selector);
        payroll.createRun(PERIOD, new address[](0), new externalEuint64[](0), d.budget, d.proof);
        vm.expectRevert(VeilPayrollBatch.InvalidBatchSize.selector);
        payroll.createRun(PERIOD, new address[](4), new externalEuint64[](4), d.budget, d.proof);
        vm.expectRevert(VeilPayrollBatch.LengthMismatch.selector);
        payroll.createRun(PERIOD, d.recipients, new externalEuint64[](2), d.budget, d.proof);
        address[4] memory bad = [address(0), employer.addr, address(payroll), address(token)];
        for (uint256 i; i < bad.length; ++i) {
            d.recipients[1] = bad[i];
            vm.expectRevert(VeilPayrollBatch.InvalidRecipient.selector);
            payroll.createRun(PERIOD, d.recipients, d.salaries, d.budget, d.proof);
        }
        d.recipients[1] = alice.addr;
        vm.expectRevert(VeilPayrollBatch.DuplicateRecipient.selector);
        payroll.createRun(PERIOD, d.recipients, d.salaries, d.budget, d.proof);
        vm.stopPrank();
    }

    function testBadSubsetNeverLocksOrTransfers() public {
        Draft memory d = _team(100 * UNIT);
        _create(d);
        vm.startPrank(employer.addr);
        vm.expectRevert(VeilPayrollBatch.InvalidBatchSize.selector);
        payroll.settle(PERIOD, new address[](0));
        vm.expectRevert(VeilPayrollBatch.InvalidBatchSize.selector);
        payroll.settle(PERIOD, new address[](4));
        d.recipients[2] = alice.addr;
        vm.expectRevert(VeilPayrollBatch.DuplicateRecipient.selector);
        payroll.settle(PERIOD, d.recipients);
        d.recipients[2] = observer.addr;
        vm.expectRevert(VeilPayrollBatch.InvalidRecipient.selector);
        payroll.settle(PERIOD, d.recipients);
        vm.stopPrank();
        (, bool started) = payroll.getRun(employer.addr, PERIOD);
        assertFalse(started);
        assertEq(_balance(employer), 75 * UNIT);
        _assertSummary(100 * UNIT, 100 * UNIT, 0, true);
    }

    function testRejectMissingWrongAndMixedProofsWithoutReplacingDraft() public {
        Draft memory d = _team(100 * UNIT);
        vm.expectRevert(VeilPayrollBatch.MissingProof.selector);
        vm.prank(employer.addr);
        payroll.createRun(PERIOD, d.recipients, d.salaries, d.budget, "");
        Draft memory wrong = _draft(1, [1 * UNIT, 0, 0], UNIT, address(token), employer.addr);
        vm.expectRevert();
        _create(wrong);
        wrong = _draft(1, [1 * UNIT, 0, 0], UNIT, address(payroll), observer.addr);
        vm.expectRevert();
        _create(wrong);
        _create(d);
        vm.expectRevert();
        _update(wrong);

        Draft memory mixed = _team(120 * UNIT);
        mixed.salaries[2] = wrong.salaries[0];
        vm.expectRevert();
        _update(mixed);
        vm.startPrank(employer.addr);
        vm.expectRevert();
        payroll.increaseBudget(PERIOD, wrong.budget, wrong.proof);
        vm.expectRevert(VeilPayrollBatch.MissingProof.selector);
        payroll.increaseBudget(PERIOD, d.budget, "");
        vm.stopPrank();
        _assertSummary(100 * UNIT, 100 * UNIT, 0, true);
        assertEq(
            euint64.unwrap(payroll.getEntry(employer.addr, PERIOD, charlie.addr).salary),
            externalEuint64.unwrap(d.salaries[2])
        );
    }

    function testNeverShareAnInputAcrossEmployeesBudgetOrPeriods() public {
        Draft memory d = _team(100 * UNIT);
        externalEuint64 second = d.salaries[1];
        d.salaries[1] = d.salaries[0];
        vm.expectRevert(VeilPayrollBatch.ReusedInput.selector);
        _create(d);
        d.salaries[1] = d.budget;
        vm.expectRevert(VeilPayrollBatch.ReusedInput.selector);
        _create(d);
        d.salaries[1] = second;
        _create(d);
        _settle(d.recipients);
        vm.startPrank(employer.addr);
        vm.expectRevert(VeilPayrollBatch.ReusedInput.selector);
        payroll.increaseBudget(PERIOD, d.salaries[0], d.proof);
        d.recipients[0] = observer.addr;
        vm.expectRevert(VeilPayrollBatch.ReusedInput.selector);
        payroll.createRun(202701, d.recipients, d.salaries, d.budget, d.proof);
        vm.stopPrank();
        _assertDenied(externalEuint64.unwrap(d.salaries[0]), observer);
    }

    function testExpiredAndRevokedOperatorRollBackThenResume() public {
        Draft memory d = _team(100 * UNIT);
        _create(d);
        bytes memory denied =
            abi.encodeWithSelector(ERC7984.ERC7984UnauthorizedSpender.selector, employer.addr, address(payroll));
        vm.warp(block.timestamp + 1 hours + 1);
        vm.expectRevert(denied);
        _settle(d.recipients);
        (, bool started) = payroll.getRun(employer.addr, PERIOD);
        assertFalse(started);
        _assertAcl(externalEuint64.unwrap(d.salaries[0]), address(0));
        _assertSummary(100 * UNIT, 100 * UNIT, 0, true);

        vm.prank(employer.addr);
        token.setOperator(address(payroll), uint48(block.timestamp + 1 hours));
        _settle(_one(alice.addr));
        vm.prank(employer.addr);
        token.setOperator(address(payroll), 0);
        vm.expectRevert(denied);
        _settle(d.recipients);
        _assertSummary(100 * UNIT, 100 * UNIT, 40 * UNIT, true);
        assertEq(_balance(employer), 35 * UNIT);
        vm.prank(employer.addr);
        token.setOperator(address(payroll), uint48(block.timestamp + 1 hours));
        _assertActuals(_settle(d.recipients), 0, 35 * UNIT, 0);
    }

    function testRevertOnSecondTransferRollsBackFirstTransferAndGrants() public {
        Draft memory d = _team(100 * UNIT);
        _create(d);
        bytes4 transfer = bytes4(keccak256("confidentialTransferFrom(address,address,bytes32)"));
        bytes memory failure = abi.encodeWithSignature("TransferUnavailable()");
        vm.mockCallRevert(address(token), abi.encodeWithSelector(transfer, employer.addr, bob.addr), failure);
        vm.expectRevert(failure);
        _settle(d.recipients);
        vm.clearMockedCalls();
        assertEq(_balance(employer), 75 * UNIT);
        assertEq(euint64.unwrap(token.confidentialBalanceOf(alice.addr)), bytes32(0));
        (, bool started) = payroll.getRun(employer.addr, PERIOD);
        assertFalse(started);
        _assertAcl(externalEuint64.unwrap(d.salaries[0]), address(0));
        _assertSummary(100 * UNIT, 100 * UNIT, 0, true);
        _assertActuals(_settle(d.recipients), 40 * UNIT, 35 * UNIT, 0);
    }

    function testRestrictTokenAndChain() public {
        vm.expectRevert(VeilPayrollBatch.InvalidNetworkOrToken.selector);
        new VeilPayrollBatch(LocalUSDC(address(0)));
        vm.chainId(97);
        vm.expectRevert(VeilPayrollBatch.InvalidNetworkOrToken.selector);
        new VeilPayrollBatch(token);
        vm.chainId(56);
        vm.expectRevert(VeilPayrollBatch.InvalidNetworkOrToken.selector);
        new VeilPayrollBatch(token);
    }

    /// forge-config: default.fuzz.runs = 32
    function testFuzzRetriesNeverExceedObligations(uint64 a, uint64 b, uint64 c) public {
        a = uint64(bound(a, 1, 25 * UNIT));
        b = uint64(bound(b, 1, 25 * UNIT));
        c = uint64(bound(c, 1, 25 * UNIT));
        uint64 total = a + b + c;
        Draft memory d = _draft(3, [a, b, c], total, address(payroll), employer.addr);
        _create(d);
        _settle(_one(bob.addr));
        _assertActuals(_settle(d.recipients), a, 0, c);
        token.mint(employer.addr, 75 * UNIT);
        _assertActuals(_settle(d.recipients), 0, 0, 0);
        _assertSummary(total, total, total, true);
        assertEq(_balance(alice), a);
        assertEq(_balance(bob), b);
        assertEq(_balance(charlie), c);
        assertEq(_balance(employer), 150 * UNIT - total);
    }
}
