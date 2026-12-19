// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;
import {EncryptedInput, TypedValue} from "@fhevm/forge/TestFhevm.sol";
import {Vm} from "forge-std/Vm.sol";
import {externalEuint64, euint128, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IACL} from "@fhevm/forge/interfaces/IACL.sol";
import {VaultFixture} from "./VeilVault.t.sol";
import {VeilVault} from "../src/VeilVault.sol";

contract VaultPayrollTest is VaultFixture {
    function group(uint256 start, uint256 n) internal view returns (address[] memory a) {
        a = new address[](n);
        for (uint256 i; i < n; i++) {
            a[i] = start + i == 0 ? outsider.addr : vm.addr(100000 + start + i);
        }
    }

    function append(uint256 start, uint256 n, uint64 salary) internal {
        TypedValue[] memory values = new TypedValue[](n);
        externalEuint64[] memory handles = new externalEuint64[](n);
        for (uint256 i; i < n; i++) {
            values[i] = tvUint64(salary);
        }
        EncryptedInput memory input = encryptValues(values, address(vault), owner.addr);
        for (uint256 i; i < n; i++) {
            handles[i] = input.externalEuint64At(i);
        }
        uint256 revision = vault.epoch();
        uint256 offset = vault.count();
        vm.prank(owner.addr);
        vault.append(revision, offset, group(start, n), handles, input.inputProof());
    }

    function cap(uint64 value) internal {
        (externalEuint64 h, bytes memory proof) = encryptUint64(value, address(vault), owner.addr);
        uint256 revision = vault.epoch();
        uint256 offset = vault.count();
        bool locked = vault.finalized();
        vm.prank(owner.addr);
        if (locked) vault.raiseBudget(h, proof);
        else vault.seal(revision, offset, h, proof);
    }

    function pay(uint256 start, uint256 n) internal {
        vm.prank(owner.addr);
        vault.settle(group(start, n));
    }

    function all() internal {
        for (uint256 i; i < 10; i += 3) {
            pay(i, i == 9 ? 1 : 3);
        }
    }

    function paid() internal returns (uint128) {
        return decrypt(vault.totalPaid(), address(vault), owner.key);
    }

    // Every group is a separate chain transaction. Keep HCU limits enabled at each boundary.
    /// forge-config: default.isolate = true
    function testTenSplitWithWholePeriodCheckAndRetry() public {
        for (uint256 i; i < 10; i += 3) {
            append(i, i == 9 ? 1 : 3, 10);
        }
        assertEq(vault.count(), 10);
        cap(99);
        deposit(vault, 70);
        all();
        assertEq(paid(), 0);
        cap(100);
        cap(1);
        all();
        assertEq(paid(), 70);
        deposit(vault, 30);
        pay(6, 3);
        all();
        all();
        assertEq(paid(), 100);
        for (uint256 i; i < 10; i++) {
            address who = vault.recipientAt(i);
            assertEq(decrypt(vault.entry(who).paid, address(vault), owner.key), 10);
        }
        assertEq(remaining(), 0);
        assertFalse(coin.isOperator(owner.addr, address(vault)));
    }

    function testAclAndLateFailureRollback() public {
        append(0, 2, 10);
        cap(20);
        deposit(vault, 20);
        IACL acl = IACL(ZamaConfig.getBscCoprocessorConfig().ACLAddress);
        bytes32 h = euint64.unwrap(vault.entry(outsider.addr).salary);
        assertFalse(acl.persistAllowed(h, outsider.addr));
        vm.expectRevert(VeilVault.InvalidRecipient.selector);
        pay(0, 3);
        assertFalse(vault.entry(outsider.addr).attempted);
        assertEq(paid(), 0);
        address second = vault.recipientAt(1);
        vm.mockCallRevert(
            address(coin),
            abi.encodeWithSignature("confidentialTransfer(address,bytes32)", second),
            bytes("token failure")
        );
        vm.expectRevert(bytes("token failure"));
        pay(0, 2);
        vm.clearMockedCalls();
        assertFalse(acl.persistAllowed(h, outsider.addr));
        assertEq(paid(), 0);
        assertEq(snapshotOf(vault), 20);
        vm.recordLogs();
        pay(0, 2);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _assertPrivacy(logs, acl, second);
        assertEq(decrypt(vault.entry(outsider.addr).paid, address(vault), outsider.key), 10);
        assertTrue(acl.persistAllowed(h, outsider.addr));
        assertFalse(acl.persistAllowed(euint64.unwrap(vault.entry(vault.recipientAt(1)).salary), outsider.addr));
        assertFalse(acl.persistAllowed(euint64.unwrap(vault.budget()), outsider.addr));
        assertFalse(acl.isAllowedForDecryption(h));
        vm.prank(outsider.addr);
        vm.expectRevert(VeilVault.Unauthorized.selector);
        vault.settle(group(0, 1));
        vm.prank(owner.addr);
        vault.close();
        vm.expectRevert(VeilVault.InvalidState.selector);
        pay(0, 1);
    }

    function _assertPrivacy(Vm.Log[] memory logs, IACL acl, address second) internal view {
        address observer = address(0x2222);
        assertFalse(acl.persistAllowed(euint128.unwrap(vault.totalSalary()), observer));
        assertFalse(acl.persistAllowed(euint128.unwrap(vault.totalPaid()), observer));
        assertFalse(acl.persistAllowed(euint64.unwrap(vault.budget()), observer));
        assertFalse(acl.persistAllowed(euint64.unwrap(vault.entry(second).paid), observer));
        assertFalse(acl.persistAllowed(euint64.unwrap(vault.entry(second).salary), observer));
        uint256 events;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(vault) || logs[i].topics[0] != keccak256("Attempt(address,bytes32)")) {
                continue;
            }
            bytes32 h = abi.decode(logs[i].data, (bytes32));
            address who = address(uint160(uint256(logs[i].topics[1])));
            assertTrue(acl.persistAllowed(h, who));
            assertFalse(acl.persistAllowed(h, who == second ? outsider.addr : second));
            assertFalse(acl.persistAllowed(h, observer));
            ++events;
        }
        assertEq(events, 2);
    }

    function testRevisionReuseAndDuplicates() public {
        append(0, 2, 4);
        (externalEuint64 h, bytes memory proof) = encryptUint64(10, address(vault), owner.addr);
        externalEuint64[] memory arr = new externalEuint64[](1);
        arr[0] = h;
        vm.startPrank(owner.addr);
        vm.expectRevert(VeilVault.InvalidRecipient.selector);
        vault.append(0, 2, group(1, 1), arr, proof);
        vault.append(0, 2, group(2, 1), arr, proof);
        vault.reset(0, 3);
        vm.expectRevert(VeilVault.InvalidState.selector);
        vault.append(0, 0, group(2, 1), arr, proof);
        vm.expectRevert(VeilVault.InvalidInput.selector);
        vault.append(1, 0, group(2, 1), arr, proof);
        vm.stopPrank();
        append(0, 1, 3);
        cap(3);
        vm.prank(owner.addr);
        vm.expectRevert(VeilVault.InvalidState.selector);
        vault.reset(1, 1);
        assertEq(decrypt(vault.totalSalary(), address(vault), owner.key), 3);
    }

    function testWideTotal() public {
        append(0, 2, type(uint64).max);
        cap(type(uint64).max);
        assertFalse(decrypt(vault.valid(), address(vault), owner.key));
    }

    function testZeroInDifferentGroup() public {
        append(0, 1, 1);
        append(1, 1, 0);
        cap(2);
        deposit(vault, 2);
        pay(0, 1);
        assertEq(paid(), 0);
    }

    /// forge-config: default.fuzz.runs = 32
    function testFuzzOverlap(uint8 n, uint8 money) public {
        uint64 salary = uint64(bound(n, 1, 33));
        uint64 funding = uint64(bound(money, 1, 100));
        append(0, 3, salary);
        cap(100);
        deposit(vault, funding);
        pay(0, 2);
        pay(1, 2);
        pay(0, 3);
        uint128 sum;
        for (uint256 i; i < 3; ++i) {
            uint64 amount = decrypt(vault.entry(vault.recipientAt(i)).paid, address(vault), owner.key);
            assertLe(amount, salary);
            sum += amount;
        }
        assertEq(sum, paid());
        assertLe(sum, funding);
    }

    function scale(uint256 size) internal {
        for (uint256 i; i < size; i += 3) {
            append(i, size - i > 3 ? 3 : size - i, 1);
        }
        cap(uint64(size));
        deposit(vault, uint64(size));
        for (uint256 i; i < size; i += 3) {
            pay(i, size - i > 3 ? 3 : size - i);
        }
        assertEq(paid(), size);
        assertEq(remaining(), 100 - size);
    }

    /// forge-config: default.isolate = true
    function testScale1() public {
        scale(1);
    }

    /// forge-config: default.isolate = true
    function testScale3() public {
        scale(3);
    }

    /// forge-config: default.isolate = true
    function testScale5() public {
        scale(5);
    }

    /// forge-config: default.isolate = true
    function testScale10() public {
        scale(10);
    }

    /// forge-config: default.isolate = true
    function testScale25() public {
        scale(25);
    }

    /// forge-config: default.isolate = true
    function testScale50() public {
        scale(50);
    }

    /// forge-config: default.isolate = true
    function testScale100() public {
        scale(100);
    }

    function testRejectRegistry() public {
        (externalEuint64 h, bytes memory proof) = encryptUint64(1, address(vault), owner.addr);
        externalEuint64[] memory arr = new externalEuint64[](1);
        arr[0] = h;
        address[] memory people = new address[](1);
        people[0] = address(registry);
        vm.prank(owner.addr);
        vm.expectRevert(VeilVault.InvalidRecipient.selector);
        vault.append(0, 0, people, arr, proof);
    }

    function snapshotOf(VeilVault target) internal returns (uint64) {
        vm.prank(owner.addr);
        target.snapshot();
        return decrypt(target.snapshotValue(), address(target), owner.key);
    }

    /// forge-config: default.isolate = true
    /// forge-config: default.fuzz.runs = 24
    function testFuzzStatefulConservation(uint256 actions) public {
        vm.prank(owner.addr);
        VeilVault other = registry.create(202703);
        deposit(other, 10);
        append(0, 3, 15);
        append(3, 1, 15);
        cap(59);
        deposit(vault, 20);
        uint64 funded = 20;
        bool valid;
        for (uint256 i; i < 8; i++) {
            uint256 move = actions % 8;
            actions >>= 3;
            if (move == 0) {
                cap(60);
                valid = true;
            } else if (move == 1) {
                deposit(vault, 7);
                funded += 7;
            } else if (move <= 3) {
                pay(move - 2, 3);
            } else {
                pay(move - 4, 1);
            }
            uint128 sum;
            for (uint256 j; j < 4; j++) {
                uint64 n = decrypt(vault.entry(vault.recipientAt(j)).paid, address(vault), owner.key);
                assertTrue(n == 0 || n == 15);
                euint64 balance = coin.confidentialBalanceOf(vault.recipientAt(j));
                if (euint64.unwrap(balance) != bytes32(0)) {
                    assertEq(decrypt(balance, address(coin), j == 0 ? outsider.key : 100000 + j), n);
                } else {
                    assertEq(n, 0);
                }
                sum += n;
            }
            assertEq(sum, paid());
            assertLe(sum, valid ? 60 : 0);
            assertEq(sum + snapshotOf(vault), funded);
            assertEq(snapshotOf(other), 10);
            assertEq(remaining(), 90 - funded);
        }
    }
}
