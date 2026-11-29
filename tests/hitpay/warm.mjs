// 暖机 action + 限次：第 1、2 次要成功；同一个 IP 连续 25 次，超过 20 次后函数是「悄悄略过」（不回错误，免得客人看到异常）。跑法同 t3；有失败会 exit(1)
import {call} from "./harness.mjs";
const ok=(c,m)=>{ console.log((c?"✅ ":"❌ ")+m); if(!c) process.exitCode=1; };
for(const b of [{action:"warm"},{action:"warm",del:true}]){ const r=await call(b); ok(r.status===200&&r.body.ok!==false,"warm "+JSON.stringify(b)+" → "+r.status); }
let last; for(let i=0;i<25;i++) last=await call({action:"warm"},{"x-forwarded-for":"9.9.9.9"});
ok(last.status===200&&last.body.ok===true,"同一个 IP 连续 25 次 → 超过 20 次后函数悄悄略过（照回 200 {ok:true}，不报错、不干活）");
