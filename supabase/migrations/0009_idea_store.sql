-- ネタ帳のネタに「お店」を結びつける（ネタを追加するときにお店を選べるようにする）
-- お店を消したときは、ネタは残して結びつきだけ外す
alter table ideas add column if not exists store_id uuid references stores(id) on delete set null;
