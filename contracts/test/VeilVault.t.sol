// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;
import {IACL} from "@fhevm/forge/interfaces/IACL.sol";
import {ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {TestFhevm} from "@fhevm/forge/TestFhevm.sol";
import {euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {LocalUSDC} from "./VeilPayroll.t.sol";
import {VeilRegistry, VeilVault} from "../src/VeilVault.sol";

contract VaultFixture is TestFhevm {
    Account owner;
    Account outsider;
    LocalUSDC coin;
    VeilRegistry registry;
    VeilVault vault;

    function setUp() public override {
        super.setUp();
        owner = makeAccount("owner");
        outsider = makeAccount("other");
        coin = new LocalUSDC();
        coin.mint(owner.addr, 100);
        registry = new VeilRegistry(coin);
        vm.prank(owner.addr);
        vault = registry.create(202702);
    }

    function deposit(VeilVault dest, uint64 amount) internal {
        (externalEuint64 input, bytes memory proof) = encryptUint64(amount, address(coin), owner.addr);
        vm.prank(owner.addr);
        coin.confidentialTransfer(address(dest), input, proof);
    }

    function remaining() internal returns (uint64) {
        return decrypt(coin.confidentialBalanceOf(owner.addr), address(coin), owner.key);
    }
}

contract VaultCustodyTest is VaultFixture {
    function testIsolatedRefundAndLateDeposit() public {
        vm.prank(owner.addr);
        VeilVault second = registry.create(202703);
        assertFalse(coin.isOperator(owner.addr, address(vault)));
        assertFalse(coin.isOperator(owner.addr, address(registry)));
        deposit(vault, 30);
        deposit(second, 50);
        assertEq(remaining(), 20);
        vm.prank(owner.addr);
        vault.snapshot();
        assertEq(decrypt(vault.snapshotValue(), address(vault), owner.key), 30);
        IACL acl = IACL(ZamaConfig.getBscCoprocessorConfig().ACLAddress);
        bytes32 h = euint64.unwrap(vault.snapshotValue());
        assertTrue(acl.persistAllowed(h, owner.addr));
        assertFalse(acl.persistAllowed(h, outsider.addr));
        assertFalse(acl.isAllowedForDecryption(h));
        assertEq(euint64.unwrap(vault.snapshotSource()), euint64.unwrap(coin.confidentialBalanceOf(address(vault))));
        vm.startPrank(owner.addr);
        vm.expectRevert(VeilVault.InvalidState.selector);
        vault.sweep();
        vault.close();
        vault.sweep();
        vault.sweep();
        vm.stopPrank();
        assertEq(remaining(), 50);
        assertNotEq(euint64.unwrap(vault.snapshotSource()), euint64.unwrap(coin.confidentialBalanceOf(address(vault))));
        deposit(vault, 4);
        assertEq(remaining(), 46);
        vm.prank(owner.addr);
        vault.sweep();
        assertEq(remaining(), 50);
        assertFalse(coin.isOperator(owner.addr, address(vault)));
        assertFalse(coin.isOperator(owner.addr, address(registry)));
    }

    function testEmptyAndInsufficient() public {
        vm.prank(owner.addr);
        vm.expectRevert(VeilVault.InvalidState.selector);
        vault.snapshot();
        deposit(vault, 101);
        vm.prank(owner.addr);
        vault.snapshot();
        assertEq(decrypt(vault.snapshotValue(), address(vault), owner.key), 0);
        assertEq(remaining(), 100);
    }

    function testIsolation() public {
        vm.startPrank(outsider.addr);
        assertNotEq(address(registry.create(202702)), address(vault));
        vm.expectRevert(VeilVault.Unauthorized.selector);
        vault.close();
        vm.expectRevert(VeilVault.Unauthorized.selector);
        vault.sweep();
        vm.expectRevert(VeilVault.Unauthorized.selector);
        vault.snapshot();
        vm.stopPrank();
        vm.startPrank(owner.addr);
        vm.expectRevert(VeilRegistry.DuplicatePeriod.selector);
        registry.create(202702);
        vm.expectRevert(VeilVault.InvalidConfiguration.selector);
        registry.create(202713);
        vm.stopPrank();
    }

    function testRegistryNetwork() public {
        vm.expectRevert(VeilVault.InvalidConfiguration.selector);
        new VeilRegistry(LocalUSDC(address(0)));
        vm.chainId(97);
        vm.expectRevert(VeilVault.InvalidConfiguration.selector);
        new VeilRegistry(coin);
        vm.chainId(56);
        vm.expectRevert(VeilVault.InvalidConfiguration.selector);
        new VeilRegistry(coin);
    }

    function testSweepRetry() public {
        deposit(vault, 40);
        vm.startPrank(owner.addr);
        vault.close();
        vm.mockCallRevert(
            address(coin),
            abi.encodeWithSignature("confidentialTransfer(address,bytes32)", owner.addr),
            bytes("offline")
        );
        vm.expectRevert(bytes("offline"));
        vault.sweep();
        vm.stopPrank();
        assertEq(remaining(), 60);
        vm.clearMockedCalls();
        vm.prank(owner.addr);
        vault.sweep();
        assertEq(remaining(), 100);
    }
}
