// 由 config.js 产生 config.json（给 web-hitpay 读，纯 JSON，不执行任何程序）。
// 用法：node tools/gen-config-json.mjs        （写出 config.json）
//       node tools/gen-config-json.mjs --check （config.json 跟 config.js 不一致就 exit 1）
import fs from "node:fs"; import vm from "node:vm";
const root = new URL("../", import.meta.url).pathname;
const w = {}; vm.runInNewContext(fs.readFileSync(root + "config.js", "utf8"), { window: w });
const out = JSON.stringify(w.SITE) + "\n";
if (process.argv.includes("--check")) {
  const cur = fs.existsSync(root + "config.json") ? fs.readFileSync(root + "config.json", "utf8") : "";
  if (cur !== out) { console.error("config.json 跟 config.js 不一致，请跑 node tools/gen-config-json.mjs"); process.exit(1); }
  console.log("config.json 一致"); 
} else { fs.writeFileSync(root + "config.json", out); console.log("已写出 config.json", out.length, "字"); }
