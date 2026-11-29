// 截单时段（自取也跟外送截单时间，用真 config.js 的 delivery.windows）。EXPECT=block 用真 config；EXPECT=allow 要用 cfg-test.js（真 config 有凑整，金额 80.56 会对不上）。
// 例：EXPECT=block FAKE_AT=2026-10-30T14:31:00+08:00 node --experimental-strip-types --import ./fakedate.mjs win.mjs
// 例：HP_CFG=$PWD/cfg-test.js EXPECT=allow FAKE_AT=2026-10-30T14:15:00+08:00 node --experimental-strip-types --import ./fakedate.mjs win.mjs
import {call,addOrder,DB} from "./harness.mjs";
const ok=(c,m)=>{ console.log((c?"✅ ":"❌ ")+m); if(!c) process.exitCode=1; };
const tail="\n\n姓名: 测试\n电话: 0123456789";
const o=addOrder({ref:"MK1030-2101",outlet:"OKR",order_type:"pickup",customer_phone:"0123456789",amount:80.56,message:"x"+tail});
const r=await call({action:"pay",ref:o.ref,token:o.token,oi:0,cart:{"A001|0|0":2}});
console.log(process.env.FAKE_AT, r.status, JSON.stringify(r.body).slice(0,90), o.status, o.confirmed_by||"");
// 期望结果用环境变量 EXPECT 指定：allow = 接单时段内（200 建付款页）；block = 截单后（400 + 订单被系统作废）。没指定就只印出来
const E=process.env.EXPECT;
if(E==="allow") { ok(r.status===200&&o.status==="pending","时段内 → 接单（"+r.status+"）"); }
if(E==="block") { ok(r.status===400&&o.status==="rejected"&&/已过网上点餐时间/.test(o.confirmed_by||""),"截单后 → 订单被系统作废（"+r.status+"）"); }
