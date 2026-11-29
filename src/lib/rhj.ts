export type StockAsset = {
  symbol: string;
  name: string;
  address: `0x${string}`;
  usdMid: number | null;
};

export async function getStockAssets(): Promise<StockAsset[]> {
  return [];
}
