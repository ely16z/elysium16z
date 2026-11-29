import { readFile } from "node:fs/promises";
import path from "node:path";

// Serve SKILL.md raw with the deployment origin substituted, so agents can
// `curl {site}/api/skill.md` and get working examples.
export async function GET(req: Request): Promise<Response> {
  const md = await readFile(path.join(process.cwd(), "SKILL.md"), "utf8");
  const origin = new URL(req.url).origin;
  return new Response(md.replaceAll("{ORIGIN}", origin), {
    headers: { "content-type": "text/markdown; charset=utf-8" },
  });
}
