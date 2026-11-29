// USDC/HYPE reads and calldata builders on top of the shared public client.
import { encodeFunctionData, getAddress } from "viem";
import { ERC20_ABI, USDC } from "./chain";
import { publicClient } from "./rpc";

export async function usdgBalance(address: string): Promise<bigint> {
  return (await publicClient().readContract({
    address: USDC,
    abi: ERC20_ABI,
    functionName: "balanceOf",
    args: [getAddress(address)],
  })) as bigint;
}

export async function ethBalance(address: string): Promise<bigint> {
  return publicClient().getBalance({ address: getAddress(address) });
}

export function buildUsdgTransfer(to: string, amountMicro: bigint): { to: `0x${string}`; data: `0x${string}` } {
  return {
    to: USDC,
    data: encodeFunctionData({
      abi: ERC20_ABI,
      functionName: "transfer",
      args: [getAddress(to), amountMicro],
    }),
  };
}
