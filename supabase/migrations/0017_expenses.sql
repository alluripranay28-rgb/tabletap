-- =====================================================================
-- 0017_expenses.sql
-- Operating expenses and the inputs to profitability reporting.
-- Module: 51
-- =====================================================================

create table expense_categories (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid references restaurants(id) on delete cascade,
  key                 text not null,
  label               text not null,
  -- Fixed costs are spread across the period; variable ones are not.
  nature              text not null default 'fixed' check (nature in ('fixed','variable')),
  is_active           boolean not null default true,
  sort_order          integer not null default 100,
  unique (restaurant_id, key)
);

insert into expense_categories (restaurant_id, key, label, nature, sort_order) values
  (null, 'rent',          'Rent',                     'fixed',    10),
  (null, 'salaries',      'Salaries and wages',       'fixed',    20),
  (null, 'electricity',   'Electricity',              'variable', 30),
  (null, 'water',         'Water',                    'variable', 40),
  (null, 'gas',           'Cooking gas',              'variable', 50),
  (null, 'ingredients',   'Ingredients and provisions','variable', 60),
  (null, 'packaging',     'Packaging',                'variable', 70),
  (null, 'maintenance',   'Repairs and maintenance',  'variable', 80),
  (null, 'marketing',     'Marketing and promotions', 'variable', 90),
  (null, 'software',      'Software subscriptions',   'fixed',   100),
  (null, 'licences',      'Licences and compliance',  'fixed',   110),
  (null, 'other',         'Other',                    'variable',120);

create table expenses (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,
  category_id         uuid not null references expense_categories(id) on delete restrict,
  supplier_id         uuid references suppliers(id) on delete set null,
  purchase_id         uuid references purchases(id) on delete set null,

  expense_date        date not null default current_date,
  amount_paise        bigint not null check (amount_paise > 0),
  tax_paise           bigint not null default 0 check (tax_paise >= 0),
  description         text not null,
  reference           text,
  attachment_url      text,

  payment_method      text check (payment_method in ('cash','upi','bank_transfer','card','credit')),
  is_recurring        boolean not null default false,
  recurrence          text check (recurrence is null or recurrence in ('monthly','quarterly','annual')),

  recorded_by         uuid references staff(id) on delete set null,
  approved_by         uuid references staff(id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
select app.attach_updated_at('expenses');
create index expenses_branch_date_idx on expenses (branch_id, expense_date desc);
create index expenses_category_idx on expenses (category_id, expense_date desc);
