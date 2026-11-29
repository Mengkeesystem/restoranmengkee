// web-delyva health：正式账号（COMPANY_CODE 不是 trydx）的监控判断。
// 函数的设定是载入时读一次，所以这里每个情况各开一个子进程。跑法：node --experimental-strip-types t14.mjs
import {execFileSync} from "node:child_process";
if(process.env.T14_CODE!==undefined){
  const ENV={SUPABASE_URL:"https://p.supabase.co",SUPABASE_SERVICE_ROLE_KEY:"srk-test",WEB_DELYVA_API_KEY:"k",WEB_DELYVA_CUSTOMER_ID:"777",WEB_DELYVA_COMPANY_CODE:process.env.T14_CODE};
  if(process.env.T14_SECRET) ENV.WEB_DELYVA_API_SECRET=process.env.T14_SECRET;
  let handler; globalThis.Deno={env:{get:k=>ENV[k]},serve:h=>{handler=h;}};
  await import("../../supabase/functions/web-delyva/index.ts");
  const r=await handler(new Request("https://p.supabase.co/functions/v1/web-delyva?health=1")); console.log(JSON.stringify({s:r.status,b:await r.json()}));
} else {
  let bad=0; const t=(n,c,x)=>{ console.log((c?"✅ ":"❌ ")+n); if(!c){bad++; console.log("   ",JSON.stringify(x));} };
  const run=(code,secret)=>JSON.parse(execFileSync(process.execPath,["--experimental-strip-types",new URL(import.meta.url).pathname],{env:{...process.env,T14_CODE:code,T14_SECRET:secret||""}}).toString().trim().split("\n").pop());
  let r=run("trydx"); t("测试账号（trydx）→ testMode=true", r.s===200&&r.b.testMode===true, r);
  r=run("my"); t("正式账号没设 API Secret → 503，提示缺 Secret（监控会报警）", r.s===503&&r.b.testMode===false&&r.b.problems.some(x=>/API Secret/.test(x)), r);
  r=run("my","s"); t("正式账号 + 有 API Secret → 200、testMode=false、没有问题", r.s===200&&r.b.ok===true&&r.b.testMode===false&&r.b.problems.length===0, r);
  process.exit(bad?1:0);
}
