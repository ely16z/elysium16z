// Local chain bootstrap: installs the mock USDC at the CANONICAL mainnet
// address (so every app code path exercises real addresses) and funds the
// demo accounts. Anvil well-known dev keys only — worthless outside anvil.
import { createPublicClient, createWalletClient, createTestClient, http, getAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { LOCAL_RPC, USDC, makeChain } from "../src/lib/chain";

// Anvil's first three well-known accounts (publicly documented dev keys).
export const DEV_KEYS = [
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
] as const;

const chain = makeChain(LOCAL_RPC);
const transport = http(LOCAL_RPC);

export async function bootstrapLocal(): Promise<void> {
  const artifactPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "mock-usdg.json");
  const artifact = JSON.parse(readFileSync(artifactPath, "utf8")) as {
    deployedBytecode: `0x${string}`;
  };

  const pub = createPublicClient({ chain, transport });
  const test = createTestClient({ chain, transport, mode: "anvil" });

  const existing = await pub.getCode({ address: USDC });
  if (!existing || existing === "0x") {
    await test.setCode({ address: USDC, bytecode: artifact.deployedBytecode });
  }

  const funder = createWalletClient({ chain, transport, account: privateKeyToAccount(DEV_KEYS[0]) });
  const MINT_ABI = [
    {
      type: "function",
      name: "mint",
      stateMutability: "nonpayable",
      inputs: [
        { name: "to", type: "address" },
        { name: "v", type: "uint256" },
      ],
      outputs: [],
    },
    {
      type: "function",
      name: "balanceOf",
      stateMutability: "view",
      inputs: [{ name: "owner", type: "address" }],
      outputs: [{ name: "", type: "uint256" }],
    },
  ] as const;

  const rows: string[] = [];
  for (const [i, key] of DEV_KEYS.entries()) {
    const addr = getAddress(privateKeyToAccount(key).address);
    const bal = (await pub.readContract({
      address: USDC,
      abi: MINT_ABI,
      functionName: "balanceOf",
      args: [addr],
    })) as bigint;
    if (bal < 1_000_000_000n) {
      const hash = await funder.writeContract({
        address: USDC,
        abi: MINT_ABI,
        functionName: "mint",
        args: [addr, 1_000n * 10n ** 6n - bal],
      });
      await pub.waitForTransactionReceipt({ hash });
    }
    const eth = await pub.getBalance({ address: addr });
    rows.push(`  human #${i}  ${addr}  ${Number(eth) / 1e18} HYPE  1000 USDC  (anvil key #${i})`);
  }

  console.log("[bootstrap] mock USDC installed at canonical address", USDC);
  console.log("[bootstrap] demo humans (import an anvil key into your wallet to drive the UI):");
  for (const r of rows) console.log(r);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  bootstrapLocal().catch((e) => {
    console.error("[bootstrap] failed:", e);
    process.exit(1);
  });
}
