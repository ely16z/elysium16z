import { encodeAbiParameters, encodeFunctionData, parseAbi, parseAbiParameters, zeroAddress } from "viem";
import { USDC } from "./chain";

export const TOPUP_ROUTER = "0xA13f7611115752DEB2B13813BDDE16A5073e4b45";
export const POOL_MANAGER = "0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1";
export const V4_QUOTER = "0x379F556c5a748BD7Cc9baF0F7A344094Ac1814f5";
export const TOPUP_POOL = { currency0: zeroAddress, currency1: USDC, fee: 3000, tickSpacing: 60, hooks: zeroAddress } as const;
export const V4_QUOTER_ABI = parseAbi([
  "function quoteExactInputSingle(((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) poolKey,bool zeroForOne,uint128 exactAmount,bytes hookData) params) returns(uint256 amountOut,uint256 gasEstimate)",
]);
export const TOPUP_ROUTER_ABI = parseAbi(["function execute(bytes commands,bytes[] inputs,uint256 deadline) payable"]);

export function encodeTopup(amountIn: bigint, minimumOut: bigint, deadline: bigint) {
  const swap = encodeAbiParameters(
    parseAbiParameters("((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) poolKey,bool zeroForOne,uint128 amountIn,uint128 amountOutMinimum,bytes hookData)"),
    [{ poolKey: TOPUP_POOL, zeroForOne: true, amountIn, amountOutMinimum: minimumOut, hookData: "0x" }],
  );
  const settle = encodeAbiParameters(parseAbiParameters("address,uint256"), [zeroAddress, amountIn]);
  const take = encodeAbiParameters(parseAbiParameters("address,uint256"), [USDC, minimumOut]);
  const actions = encodeAbiParameters(parseAbiParameters("bytes,bytes[]"), ["0x060c0f", [swap, settle, take]]);
  return encodeFunctionData({ abi: TOPUP_ROUTER_ABI, functionName: "execute", args: ["0x10", [actions], deadline] });
}
