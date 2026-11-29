// 2026-11-29 优惠码服务器端校验：有效 / 假码 / 过期 / 没到最低消费 / 封顶 / 金额被改。
// 跑法：HP_CFG=$PWD/cfg-vouch.js FAKE_AT=2026-10-30T12:30:00+08:00 node --experimental-strip-types --import ./fakedate.mjs t13.mjs
import {call,addOrder} from "./harness.mjs";
const ok=(c,m)=>console.log((c?"✅ ":"❌ ")+m);
const mk=(ref,amt,ph="0198880000")=>addOrder({ref,outlet:"OKR",order_type:"pickup",customer_name:"测试",customer_phone:ph,amount:amt,message:"x\\n\\n姓名: 测试\\n电话: "+ph+"\\n自取日期: 2026-10-30"});
const pay=(o,cart,v)=>call({action:"pay",ref:o.ref,token:o.token,oi:0,cart,voucher:v,pm:"duitnow"});
let o,r;
o=mk("MK1129-5001",73.14); r=await pay(o,{"A001|0|0":2},"TEST10"); ok(r.status===200&&r.body.url,"有效的码 → 折扣照算（73.14）通过："+(r.body.error||"ok"));
o=mk("MK1129-5002",73.14); r=await pay(o,{"A001|0|0":2},"NOPE");   ok(r.status>=400&&/无效或已过期/.test(r.body.error||""),"不存在的码 → 被挡："+(r.body.error||""));
o=mk("MK1129-5003",73.14); r=await pay(o,{"A001|0|0":2},"OLD1");   ok(r.status>=400&&/无效或已过期/.test(r.body.error||""),"过期的码（到 2026-10-01）→ 被挡："+(r.body.error||""));
o=mk("MK1129-5004",40.28); r=await pay(o,{"A001|0|0":1},"TEST10"); ok(r.status===200&&r.body.url,"没到最低消费（35 < 50）→ 不打折，照原价 40.28 通过："+(r.body.error||"ok"));
o=mk("MK1129-5005",36.28); r=await pay(o,{"A001|0|0":1},"TEST10"); ok(r.status>=400,"没到最低消费却硬报打折价 → 金额对不上，被挡："+(r.body.error||""));
o=mk("MK1129-5006",330.72); r=await pay(o,{"A001|0|0":9},"TEST10"); ok(r.status===200&&r.body.url,"折扣封顶（9 份 315，10% 超过上限 30 → 只减 30）→ 330.72 通过："+(r.body.error||"ok"));
o=mk("MK1129-5007",80.56); r=await pay(o,{"A001|0|0":2},"TEST10"); ok(r.status>=400&&/金额/.test(r.body.error||""),"客人把折扣拿掉、报原价 → 金额对不上，被挡");
o=mk("MK1129-5008",73.14); r=await pay(o,{"A001|0|0":2},"test10"); ok(r.status===200,"小写的码也认（服务器转大写）："+(r.body.error||"ok"));
