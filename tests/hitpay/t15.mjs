// web-delyva 2026-12-16：建单可带 extId（vendor id，Secret 设了才送；分店专用优先；非法字去掉；被 Delyva 拒绝会去掉重试）。跑法：node --experimental-strip-types t15.mjs
let ok=0,bad=0; const t=(n,c,x)=>{ if(c){ok++;console.log("✅",n);} else {bad++;console.log("❌",n,x===undefined?"":JSON.stringify(x));} };
const ENV={SUPABASE_URL:"https://p.supabase.co",SUPABASE_SERVICE_ROLE_KEY:"srk-test",WEB_DELYVA_API_KEY:"k",WEB_DELYVA_CUSTOMER_ID:"777",WEB_DELYVA_COMPANY_CODE:"my",WEB_DELYVA_API_SECRET:"s",WEB_DELYVA_SENDER_PHONE:"0123456789"};
let handler; globalThis.Deno={env:{get:k=>ENV[k]},serve:h=>{handler=h;}};
const J=(x,s=200)=>new Response(JSON.stringify(x),{status:s,headers:{"content-type":"application/json"}});
const order={id:55,ref:"MK1216-0001",order_type:"delivery",status:"paid",outlet_idx:0,courier_order_id:null,courier_status:null,amount:40,customer_name:"A",customer_phone:"0123456789",
  dest:{address:"1 Jalan Test, 58100 Kuala Lumpur",unit:"",lat:3.07,lng:101.67,items:2,note:""}};
let creates=[], rejectExt=false;
const svc={service:{name:"GrabExpress Instant - Bike",code:"GE-B-MY"},serviceCompany:{name:"GrabExpress",companyCode:"GRAB"},price:{amount:15},duration:1700};
globalThis.fetch=async(u,init={})=>{ u=String(u); const m=(init.method||"GET").toUpperCase();
  if(u.includes("/rest/v1/web_outlets")) return J([{idx:0,delivery:true,name:"OKR",address:"97 Jln Klang Lama",postcode:"58100",state:"KUL",lat:3.07,lng:101.67,phone:"0172408981"}]);
  if(u.includes("/rest/v1/web_orders")){ if(m==="PATCH") return J([{...order,...JSON.parse(init.body)}]); return J([order]); }
  if(u.includes("instantQuote")) return J({data:{services:[svc]}});
  if(u.includes("/order/ms2781/create")){ const b=JSON.parse(init.body); creates.push(b); if(rejectExt&&"extId" in b) return J({message:"extId is not allowed"},400); return J({data:{deliveryService:{orderId:"D1",trackingNumber:"T1"}}}); }
  if(u.includes("/functions/v1/web-push")) return J({ok:true});
  throw new Error("unexpected "+m+" "+u); };
await import("../../supabase/functions/web-delyva/index.ts?x="+Math.random());
const dispatch=async()=>{ creates=[]; const r=await handler(new Request("https://p.supabase.co/functions/v1/web-delyva",{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer srk-test"},body:JSON.stringify({action:"dispatch",id:55})})); return {s:r.status,b:await r.json()}; };
let r=await dispatch(); t("没设 extId → 建单不带 extId（跟以前一样）", r.s===200&&creates.length===1&&!("extId" in creates[0]), {r,c:creates});
ENV.WEB_DELYVA_EXT_ID="mengkee-all"; r=await dispatch(); t("设了共用 WEB_DELYVA_EXT_ID → 带 extId", creates.length===1&&creates[0].extId==="mengkee-all", creates);
ENV.WEB_DELYVA_EXT_ID_0="mengkee-okr"; r=await dispatch(); t("分店专用 WEB_DELYVA_EXT_ID_0 优先", creates[0].extId==="mengkee-okr", creates);
ENV.WEB_DELYVA_EXT_ID_0="bad id!<x>/ok_1"; r=await dispatch(); t("不合法的字被去掉（只留字母数字 . _ -）", creates[0].extId==="badidxok_1", creates[0]);
ENV.WEB_DELYVA_EXT_ID_0="mengkee-okr"; rejectExt=true; r=await dispatch(); t("Delyva 拒绝 extId → 去掉 extId 自动重试，订单照样叫到车", r.s===200&&creates.length===2&&"extId" in creates[0]&&!("extId" in creates[1]), {r,c:creates});
t("订单号和 source 照旧带着", creates[1].orderNumber==="MK1216-0001"&&creates[1].source==="mengkee-website", creates[1]);
console.log(`${ok} ✅ / ${bad} ❌`); process.exit(bad?1:0);
