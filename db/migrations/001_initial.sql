-- Multi-tenant schema: every business table carries company_id and every query filters on it.
create table companies(id serial primary key, name text not null, created_at timestamptz default now());
create table users(id serial primary key, company_id int not null references companies on delete cascade,
  email text unique not null, password_hash text not null, role text not null default 'worker' check(role in('admin','worker')));
create table items(id serial primary key, company_id int not null references companies on delete cascade,
  sku text not null, name text not null, barcode text not null, unique(company_id,sku), unique(company_id,barcode));
create table locations(id serial primary key, company_id int not null references companies on delete cascade,
  code text not null, barcode text not null, kind text not null default 'STORAGE', -- STORAGE | RECV | PACK | DOCK (last three created at signup)
  unique(company_id,code), unique(company_id,barcode));
create table stock(company_id int not null references companies on delete cascade, item_id int not null references items, location_id int not null references locations,
  qty int not null check(qty>=0), primary key(item_id,location_id));
create table movements(id bigserial primary key, company_id int not null references companies on delete cascade, item_id int references items,
  from_loc int references locations, to_loc int references locations, qty int not null check(qty>0), reason text not null, ref text, created_at timestamptz default now());
create table orders(id serial primary key, company_id int not null references companies on delete cascade, number int not null, -- number is per company (1,2,3...)
  type text not null check(type in('PO','SO')), ref text not null, status text not null default 'OPEN', created_at timestamptz default now(), unique(company_id,number));
-- PO: OPEN -> RECEIVED.  SO: OPEN -> PICKED -> PACKED -> LOADED -> SHIPPED
create table order_lines(id serial primary key, company_id int not null references companies on delete cascade, order_id int references orders on delete cascade,
  item_id int references items, qty int not null, done_qty int not null default 0);
create index on users(company_id); create index on stock(company_id); create index on movements(company_id); create index on order_lines(company_id);
create table counts(id serial primary key, company_id int not null references companies on delete cascade, number int not null, scope text not null default '', -- scope = bin-code prefix, '' = all storage bins
  status text not null default 'OPEN' check(status in('OPEN','APPROVED','CANCELLED')), created_by int references users on delete set null,
  created_at timestamptz default now(), closed_at timestamptz, unique(company_id,number));
create table count_lines(id serial primary key, company_id int not null references companies on delete cascade, count_id int not null references counts on delete cascade,
  item_id int not null references items, location_id int not null references locations, expected int not null, counted int check(counted>=0), applied int,
  unique(count_id,item_id,location_id));
create index on counts(company_id); create index on count_lines(company_id);
