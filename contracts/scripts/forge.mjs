// The upstream 1.7.1 npm launcher exits with 0 even when Forge fails.
// Run the same local platform binary and propagate its status to npm and CI.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { BINARY_NAME, PLATFORM_SPECIFIC_PACKAGE_NAME } from "@foundry-rs/forge/const.mjs";

const platformPackage = PLATFORM_SPECIFIC_PACKAGE_NAME("forge");
if (!platformPackage) throw new Error("Unsupported Forge platform");
const binary = fileURLToPath(import.meta.resolve(`${platformPackage}/bin/${BINARY_NAME("forge")}`));
const result = spawnSync(binary, process.argv.slice(2), { stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
