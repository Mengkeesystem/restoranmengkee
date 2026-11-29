// 2026-11-29 优惠码「每个电话限用一次」。跑法：HP_CFG=$PWD/cfg-once.js FAKE_AT=2026-10-30T12:30:00+08:00 node --experimental-strip-types --import ./fakedate.mjs t12.mjs
import {call,addOrder,DB} from "./harness.mjs";
const ok=(c,m)=>console.log((c?"✅ ":"❌ ")+m);
const cart={"A001|0|0":2};   // 2 份松鱼头 RM70，够 minSpend 50
const msg=(ph,line)=>"【网上点餐 - 自取】\n"+line+"\n\n姓名: 测试\n电话: "+ph+"\n• A001 招牌蒸松鱼头 x2 = RM 70.00\n合计: RM 70.00\n自取日期: 2026-10-30";
const mk=(ref,ph,line="优惠码: TEST10 (测试九折)")=>addOrder({ref,outlet:"OKR",order_type:"pickup",customer_name:"测试",customer_phone:ph,amount:0,message:msg(ph,line)});
const pay=(o,v="TEST10")=>call({action:"pay",ref:o.ref,token:o.token,oi:0,cart,voucher:v,pm:"duitnow"});
// 第一次：成功（服务器算出带码金额 73.14：70 − 7 + 打包盒 + SST）
const AMT=73.14; let o1=mk("MK1129-4001","012-345 6789"); o1.amount=AMT; let r=await pay(o1);
ok(r.status===200&&r.body.url,"第一次用优惠码 → 通过（"+(r.body.error||"ok")+"）");
// 同一个电话（不同写法）再用：被挡；这张单还在待付款+已建付款页 → 算用过
let o2=mk("MK1129-4002","+60123456789"); o2.amount=AMT; r=await pay(o2);
ok(r.status>=400&&/只能用一次/.test(r.body.error||""),"同一个电话（+60 写法）再用 → 被挡：" + (r.body.error||""));
// 别的电话可以用
let o3=mk("MK1129-4003","0198887777"); o3.amount=AMT; r=await pay(o3);
ok(r.status===200&&r.body.url,"别的电话 → 可以用");
// 第一张已付款后，同电话仍被挡
o1.status="paid"; let o4=mk("MK1129-4004","0123456789"); o4.amount=AMT; r=await pay(o4);
ok(r.status>=400&&/只能用一次/.test(r.body.error||""),"第一张已付款后，同电话仍被挡");
// 第一张取消/逾期 → 不算用过
o1.status="rejected"; let o5=mk("MK1129-4005","0123456789"); o5.amount=AMT; r=await pay(o5);
ok(r.status===200&&r.body.url,"第一张取消后，同电话可以再用："+(r.body.error||"ok"));
// 不带码照常下单
let o6=mk("MK1129-4006","0123456789","x"); o6.amount=80.56; r=await call({action:"pay",ref:o6.ref,token:o6.token,oi:0,cart,voucher:"",pm:"duitnow"});
ok(r.status===200&&r.body.url,"不带码不受影响（"+(r.body.error||"ok")+"）");
