-- 2026-11-29 没拍照也可以按「完成」（业主：要二次确认 + 告知自己负责；仍然保留拍照上传）
-- 可重复跑。做法：店员完成订单时，completed_by 带「没拍照确认」字样 → 数据库放行；
-- 没带这个字样、又没有照片 → 照旧拒绝（所以绕过网页直接调 API 也要明说「没拍照确认」）。
-- 「操作记录」会自动记下这笔（order_complete 的说明里有 completed_by，所以看得出是「没拍照确认」）。
create or replace function public.web_orders_need_proof()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user = 'authenticated' and new.completed_at is not null and old.completed_at is null
     and not exists (select 1 from public.web_order_proofs where order_id = new.id)
     and coalesce(new.completed_by, '') not like '%没拍照确认%' then
    raise exception 'need_proof: 请先拍照上传出餐照片，或二次确认「没拍照」后再完成';
  end if;
  return new;
end $$;
