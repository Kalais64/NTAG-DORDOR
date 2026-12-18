# Traceability Langkah BP → Entitas
_2026-12-02, rev. 2026-12-08 (amandemen ADR-003/004 + Fase 1 gelombang 2, review PR #26), rev. 2026-12-15 (batas & izin diskon CORE_IAM-011, `pin_override_grant` CORE_IAM-012, diskon CORE_POS-008), rev. 2026-12-16 (open bill/non-tunai/void/refund CORE_POS-009..013, editor kebijakan POS CORE_POS-014) · business-analyst · validasi `ERD.md` terhadap `docs/processes/`. W = ditulis, R = dibaca._
Lintas langkah (tidak diulang per baris): refresh sesi PIN = BP-03.S1 (`auth_session`); login backoffice, ganti kata sandi & refresh sesi
backoffice = BP-01.S5 (CORE_IAM-005/006); job pembersihan PLATFORM-012 menghapus `auth_session` & `account_login_grant` kedaluwarsa (pemeliharaan,
bukan langkah BP); SSE membaca `outbox_event` di setiap langkah yang
memancarkan event; ModuleGuard membaca `outlet_module` di setiap endpoint modul opsional.
Tulisan ke entitas modul lain selalu lewat facade pemiliknya dalam transaksi yang sama dan ditandai "via facade <pemilik>";
"handler <modul>" = ditulis pendengar event (event antar modul opsional hanya mengikuti tepi matrix, `docs/processes/README.md`). Setiap handler juga menulis `processed_event` dan membaca `outlet_module` (dicantumkan pada langkah utama).

## 1. Langkah → entitas
| Langkah | W | R |
|---|---|---|
| BP-01.S1 | tenant, subscription, account, user_tenant_membership, user, role, role_permission, role_default_grant, user_outlet_role, audit_log, outbox_event | account, tenant, platform_setting |
| BP-01.S2 | outlet, audit_log, outbox_event; handler core-pos: outlet_tax_settings, outlet_payment_method; handler core-shift: outlet_shift_settings; processed_event | tenant, subscription, outlet, audit_log (rate-limit resolver CLI), platform_setting, outbox_event, processed_event |
| BP-01.S3 | outlet_tax_settings, tax_settings_history (versi yang digantikan, transaksi `PUT` pajak), outlet_pos_settings (upsert lazy CORE_POS-014), outlet_shift_settings, outlet_payment_method, outlet (profil & struk), outlet_device_settings, print_route (`auto_print`), audit_log, outbox_event (`TaxSettingsChanged`) | outlet, outlet_tax_settings, outlet_pos_settings, outlet_shift_settings, outlet_payment_method, outlet_device_settings, print_route, user_outlet_role, role_permission |
| BP-01.S4 | outlet_module, audit_log, outbox_event (`OutletModuleEnabled/Disabled`); handler mod-kds: station (bawaan), processed_event (`skipped_module_inactive` bila modul pendengar nonaktif); area, dining_table, station, aggregator_connection, gl_account, posting_rule, fiscal_period | outlet_module, outlet, tenant, audit_log (rate-limit resolver CLI), platform_setting, gl_account, station |
| BP-01.S5 | account (kunci login, ganti/reset kata sandi via fungsi `sys_fn`), account_login_grant (challenge/tiket sekali pakai), user_tenant_membership, user (PIN, status), role, role_permission, role_default_grant (sync izin bawaan), user_outlet_role, outlet (`setup → active`), auth_session (sesi backoffice; cabut saat nonaktif/reset), audit_log | account, account_login_grant, user_tenant_membership, tenant, outlet, role, role_permission, role_default_grant, user, user_outlet_role, auth_session, platform_setting |
| BP-01.S6 | pairing_code, device (`retiring`/`revoked`), printer, print_route, audit_log, outbox_event; via facade core-iam: outlet (`setup → active`), auth_session (cabut), user (`pin_reset_required` saat dicabut "dicuri") | pairing_code, platform_setting, outlet, device, outlet_device_settings, auth_session |
| BP-01.S7 | outlet_payment_method, payment_credential, audit_log | outlet, payment_credential |
| BP-01.S8 | tenant, subscription, platform_setting, audit_log | tenant, subscription, platform_setting |
| BP-02.S1 | category | category |
| BP-02.S2 | category, product, variant, catalog_version, price_snapshot, audit_log, outbox_event (impor CSV, CORE_CATALOG-002) | category, product, variant, modifier_group, product_modifier_group |
| BP-02.S3 | modifier_group, modifier_option, product_modifier_group, catalog_version, price_snapshot, audit_log, outbox_event (CORE_CATALOG-003) | product, variant, modifier_group, modifier_option, product_modifier_group |
| BP-02.S4 | ingredient, unit_conversion, recipe, recipe_line | variant, modifier_option, ingredient, unit_conversion |
| BP-02.S5 | outlet_price, audit_log | variant, outlet |
| BP-02.S6 | station_route | station, category, product |
| BP-02.S7 | catalog_version (core-catalog saja, upsert lazy), price_snapshot (harga versi yang digantikan, transaksi kenaikan versi; `GET /pos/snapshot` tidak menulis), outbox_event; handler mod-delivery: aggregator_menu_mapping, processed_event | category, product, variant, modifier_group, modifier_option, product_modifier_group, outlet_price, catalog_version, outlet_tax_settings, aggregator_connection, outbox_event |
| BP-02.S8 | outlet_price, catalog_version, price_snapshot, outbox_event | variant, outlet_price |
| BP-03.S1 | auth_session, user (hitung gagal/kunci/blokir PIN), pin_device_throttle, audit_log (`auth.pin_locked`/`pin_blocked`/`pin_unlocked`/`pin_device_throttled`, `auth.refresh_reuse`, `auth.session_revoked`) | user, auth_session, user_outlet_role, role, role_permission, device, platform_setting, pin_device_throttle |
| BP-03.S2 | shift, business_day, outbox_event | outlet_shift_settings, outlet, device, business_day, tenant |
| BP-03.S3 | payment, refund (core-pos; `shift_id` dari facade `CoreShift.currentShift`) | shift (via facade core-shift) |
| BP-03.S4 | cash_movement, audit_log, outbox_event | shift, outlet_shift_settings |
| BP-03.S5 | cash_movement, audit_log | shift |
| BP-03.S6 | shift | shift |
| BP-03.S7 | shift, outbox_event; via facade core-device: print_job | shift, cash_movement, print_route, printer; payment, refund lewat `ShiftTenderPort` (port core-shift, implementasi core-pos) |
| BP-03.S8 | shift, audit_log | user_outlet_role, role_permission, outlet_shift_settings |
| BP-04.S1 | order, order_line, order_line_modifier, receipt_counter, idempotency_record; mod-table-qr: table_session, table_session_table; mod-delivery: aggregator_order | variant, product, modifier_group, modifier_option, product_modifier_group, outlet_price, outlet_tax_settings, outlet_pos_settings, receipt_counter, device, outlet_module; mod-table-qr: area, dining_table; mod-delivery: aggregator_connection, aggregator_menu_mapping |
| BP-04.S2 | order; mod-delivery: aggregator_order | order, outlet_module, aggregator_order |
| BP-04.S3 | order_line, outbox_event | order, order_line |
| BP-04.S4 | order, order_discount, outbox_event (`OrderPaid@2`), audit_log (`pos.discount.apply`, `auth.pin_override_granted`) (CORE_POS-008); PIN atasan (`POST /auth/pin-override`, CORE_IAM-012): pin_override_grant, user (hitungan PIN), pin_device_throttle; via facade core-iam: pin_override_grant (`consumed_at`, transaksi order); mod-crm: promotion_redemption, point_ledger (lalu via facade core-pos: order_discount) | order_line, role (`manual_discount_limit_bp`, CORE_IAM-011), role_permission (`pos.discount.override`, CORE_IAM-011), user, user_outlet_role, pin_override_grant, platform_setting (`auth.pin_override_ttl_seconds`); mod-crm: promotion, voucher, reward, point_ledger, customer, loyalty_program |
| BP-04.S5 | payment, payment_webhook_event, idempotency_record | order, outlet_payment_method, payment_credential, shift, payment_webhook_event, idempotency_record |
| BP-04.S6 | order, outbox_event; via facade core-device: print_job (bila `print_route.auto_print`, atau ketukan "Cetak"); handler mod-table-qr: table_session, processed_event | payment, print_route, printer, outlet |
| BP-04.S7 | order, order_line, audit_log; mod-table-qr: table_session, table_session_table | order, dining_table, table_session, table_session_table |
| BP-04.S8 | order, order_line, audit_log, outbox_event; via facade core-iam: pin_override_grant (`consumeOverride`, CORE_POS-011) | order_line, role_permission, pin_override_grant |
| BP-04.S9 | refund, refund_line, order (`refund_status`), audit_log, outbox_event; via facade core-iam: pin_override_grant (`consumeOverride`, CORE_POS-012) | payment, refund, order_line, outlet_pos_settings, payment_credential, shift, role_permission, pin_override_grant |
| BP-04.S10 | order (+ `client_total`, `client_receipt_no`, flag), order_line, order_line_modifier, payment, shift, device (`last_receipt_seq`, hitungan antrean, `retiring → revoked`), idempotency_record, audit_log (`pos.price_mismatch`, `auth.device_sync_token`), outbox_event; via facade core-device: print_job (`offline_local`, `printed`) | idempotency_record, order, device, outlet_device_settings, price_snapshot + catalog_version (via facade core-catalog `pricesAt`), tax_settings_history, outlet_tax_settings, outlet_price, shift, printer, user, user_outlet_role, auth_session (jendela PIN offline) |
| BP-04.S11 | order, order_line, outbox_event; handler mod-table-qr: table_session; handler mod-delivery: aggregator_order | order_line, role_permission |
| BP-05.S1 | kds_ticket (+flag `late_sync`), kds_ticket_item, processed_event | station, station_route, outlet_module, processed_event |
| BP-05.S2 | print_job, outbox_event | station, kds_ticket, kds_ticket_item, print_route, printer, outbox_event |
| BP-05.S3 | kds_ticket, kds_ticket_item | kds_ticket, kds_ticket_item |
| BP-05.S4 | kds_ticket, kds_ticket_item; via facade core-pos: order, order_line, outbox_event; handler `OrderReady` (stasiun `ticket`): kds_ticket, kds_ticket_item, processed_event | kds_ticket_item, station |
| BP-05.S5 | kds_ticket; via facade core-pos: order, order_line, outbox_event | kds_ticket |
| BP-05.S6 | kds_ticket_item, print_job, processed_event | kds_ticket_item, print_route |
| BP-05.S7 | kds_ticket, print_job | kds_ticket, print_job, printer |
| BP-06.S1 | stock_movement, stock_balance, processed_event | recipe, recipe_line, stock_balance, outlet_module |
| BP-06.S2 | stock_movement, stock_balance, processed_event | stock_movement, stock_balance |
| BP-06.S3 | stock_movement, stock_balance (facade `Inventory.receiveStock(tx)` dari BP-07.S5/S8, atau penerimaan langsung); penerimaan langsung: outbox_event (`StockReceived`), via facade core-shift: cash_movement | unit_conversion, stock_balance, shift |
| BP-06.S4 | production_batch, stock_movement, stock_balance | production_batch, ingredient, recipe, recipe_line, stock_balance |
| BP-06.S5 | waste_record, stock_movement, stock_balance, outbox_event | waste_record, recipe, recipe_line, stock_balance |
| BP-06.S6 | stock_transfer, stock_transfer_line, stock_movement, stock_balance, waste_record | stock_transfer, stock_transfer_line, stock_balance, outlet |
| BP-06.S7 | stock_count, stock_count_line, stock_movement, stock_balance, outbox_event | stock_count, stock_count_line, stock_balance |
| BP-06.S8 | outbox_event | stock_balance, ingredient |
| BP-07.S1 | supplier, supplier_item | supplier, ingredient, unit_conversion |
| BP-07.S2 | purchase_request, purchase_request_line | stock_balance, supplier_item |
| BP-07.S3 | purchase_request, audit_log | purchase_request, purchase_request_line |
| BP-07.S4 | purchase_order, purchase_order_line, purchase_request | purchase_request_line, supplier, supplier_item |
| BP-07.S5 | goods_receipt, goods_receipt_line, purchase_order, supplier_item, outbox_event; via facade mod-inventory: stock_movement, stock_balance | purchase_order, purchase_order_line |
| BP-07.S6 | supplier_bill, outbox_event | goods_receipt, goods_receipt_line, purchase_order_line |
| BP-07.S7 | supplier_payment, supplier_bill, outbox_event; via facade core-shift: cash_movement | supplier_bill, shift |
| BP-07.S8 | goods_receipt, goods_receipt_line, supplier_item, outbox_event; via facade mod-inventory: stock_movement, stock_balance | supplier |
| BP-08.S1 | customer, audit_log, outbox_event | customer |
| BP-08.S2 | via facade core-pos: order | customer |
| BP-08.S3 | promotion_redemption, point_ledger; via facade core-pos: order_discount, order | customer, promotion, voucher, reward, point_ledger, membership_tier, promotion_redemption |
| BP-08.S4 | point_ledger, customer, promotion_redemption, voucher, processed_event | loyalty_program, membership_tier, promotion_redemption |
| BP-08.S5 | point_ledger, promotion_redemption, voucher, processed_event | point_ledger, promotion_redemption |
| BP-08.S6 | point_ledger | loyalty_program, point_ledger |
| BP-08.S7 | loyalty_program, membership_tier, reward, promotion, voucher | loyalty_program, outlet |
| BP-08.S8 | customer, audit_log | customer |
| BP-09.S1 | business_day | business_day, shift, order, payment, device |
| BP-09.S2 | business_day, outbox_event; handler core-catalog: outlet_price, processed_event | business_day, outlet, outlet_shift_settings, outlet_price |
| BP-09.S3 | daily_outlet_summary, daily_item_sales | order, order_line, order_line_modifier, order_discount, payment, refund, refund_line, cash_movement, shift (lewat `reporting.*`) |
| BP-09.S4 | daily_outlet_summary, audit_log | daily_outlet_summary, payment |
| BP-09.S5 | daily_outlet_summary, daily_item_sales, audit_log | daily_outlet_summary, order |
| BP-09.S6 | — | account, user_tenant_membership, user_outlet_role, outlet, daily_outlet_summary, daily_item_sales |
| BP-09.S7 | — | daily_outlet_summary, outlet_tax_settings, outlet |
| BP-09.S8 | expense, journal_entry, journal_line, processed_event | expense, posting_rule, gl_account, fiscal_period, stock_movement, supplier_bill, supplier_payment, cash_movement |
| BP-09.S9 | fiscal_period | journal_entry, journal_line, gl_account |
| BP-09.S10 | — | audit_log |

## 2. Entitas → langkah (W · R) — cek entitas yatim
Diturunkan dari §1 (dua langkah pertama per kolom); setiap entitas di §2 muncul di kolom W **dan** R §1.

| Schema | Entitas (W · R) |
|---|---|
| `platform` | tenant (01.S1, 01.S8 · 01.S2, 01.S8) · subscription (01.S1, 01.S8 · 01.S2, 01.S8) · platform_setting (01.S8 · 01.S6, 03.S1) · account (01.S1, 01.S5 · 01.S1, 01.S5) · account_login_grant (01.S5 · 01.S5) · user_tenant_membership (01.S1, 01.S5 · 09.S6) · pairing_code (01.S6 · 01.S6) · outlet_module (01.S4 · 01.S4, 04.S1) · outbox_event (01.S1, 01.S2 · 02.S7, 05.S2) · processed_event (01.S2, 02.S7 · 01.S2, 05.S1) · idempotency_record (04.S1, 04.S5 · 04.S5, 04.S10) · audit_log (01.S1, 01.S3 · 09.S10) |
| `iam` | outlet (01.S2 · 01.S3, 01.S4) · user (01.S1, 01.S5 · 03.S1) · role (01.S1, 01.S5 · 01.S5, 03.S1) · role_permission (01.S1, 01.S5 · 03.S1, 03.S8) · role_default_grant (01.S1, 01.S5 · 01.S5) · user_outlet_role (01.S1, 01.S5 · 03.S1, 03.S8) · auth_session (03.S1 · 03.S1) · pin_device_throttle (03.S1 · 03.S1) · pin_override_grant (04.S4 · 04.S4) |
| `device` | device (01.S6, 04.S10 · 01.S6, 03.S1) · outlet_device_settings (01.S3 · 01.S6, 04.S10) · printer (01.S6 · 03.S7, 04.S6) · print_route (01.S6 · 03.S7, 04.S6) · print_job (03.S7, 04.S6 · 05.S7) |
| `catalog` | category (02.S1 · 02.S1, 02.S2) · product (02.S2 · 02.S3, 02.S6) · variant (02.S2 · 02.S4, 02.S5) · modifier_group (02.S3 · 02.S7, 04.S1) · modifier_option (02.S3 · 02.S4, 02.S7) · product_modifier_group (02.S3 · 02.S7, 04.S1) · outlet_price (02.S5, 02.S8 · 02.S7, 02.S8) · catalog_version (02.S7, 02.S8 · 02.S7, 04.S10) · price_snapshot (02.S2, 02.S7 · 04.S10) |
| `pos` | outlet_tax_settings (01.S2, 01.S3 · 01.S3, 02.S7) · tax_settings_history (01.S3 · 04.S10) · outlet_pos_settings (01.S3 · 01.S3, 04.S1, 04.S9) · outlet_payment_method (01.S2, 01.S7 · 04.S5) · payment_credential (01.S7 · 01.S7, 04.S5) · receipt_counter (04.S1 · 04.S1) · order (04.S1, 04.S2 · 04.S2, 04.S3) · order_line (04.S1, 04.S3 · 04.S3, 04.S4) · order_line_modifier (04.S1, 04.S10 · 09.S3) · order_discount (04.S4, 08.S3 · 09.S3) · payment (03.S3, 04.S5 · 03.S7, 04.S6) · payment_webhook_event (04.S5 · 04.S5) · refund (03.S3, 04.S9 · 03.S7, 04.S9) · refund_line (04.S9 · 09.S3) |
| `shift` | outlet_shift_settings (01.S2, 01.S3 · 01.S3, 03.S2) · business_day (03.S2, 09.S1 · 03.S2, 09.S1) · shift (03.S2, 03.S6 · 03.S3, 03.S4) · cash_movement (03.S4, 03.S5 · 03.S7, 09.S3) |
| `report` | daily_outlet_summary (09.S3, 09.S4 · 09.S4, 09.S5) · daily_item_sales (09.S3, 09.S5 · 09.S6) |
| `table_qr` | area (01.S4 · 04.S1) · dining_table (01.S4 · 04.S1, 04.S7) · table_session (04.S1, 04.S6 · 04.S7) · table_session_table (04.S1, 04.S7 · 04.S7) |
| `kds` | station (01.S4 · 01.S4, 02.S6, 05.S1, 05.S4) · station_route (02.S6 · 05.S1) · kds_ticket (05.S1, 05.S3 · 05.S2, 05.S3) · kds_ticket_item (05.S1, 05.S3 · 05.S2, 05.S3) |
| `inventory` | ingredient (02.S4 · 02.S4, 06.S4) · unit_conversion (02.S4 · 02.S4, 06.S3) · recipe (02.S4 · 06.S1, 06.S4) · recipe_line (02.S4 · 06.S1, 06.S4) · stock_balance (06.S1, 06.S2 · 06.S1, 06.S2) · stock_movement (06.S1, 06.S2 · 06.S2, 09.S8) · production_batch (06.S4 · 06.S4) · waste_record (06.S5, 06.S6 · 06.S5) · stock_transfer (06.S6 · 06.S6) · stock_transfer_line (06.S6 · 06.S6) · stock_count (06.S7 · 06.S7) · stock_count_line (06.S7 · 06.S7) |
| `procurement` | supplier (07.S1 · 07.S1, 07.S4) · supplier_item (07.S1, 07.S5 · 07.S2, 07.S4) · purchase_request (07.S2, 07.S3 · 07.S3) · purchase_request_line (07.S2 · 07.S3, 07.S4) · purchase_order (07.S4, 07.S5 · 07.S5) · purchase_order_line (07.S4 · 07.S5, 07.S6) · goods_receipt (07.S5, 07.S8 · 07.S6) · goods_receipt_line (07.S5, 07.S8 · 07.S6) · supplier_bill (07.S6, 07.S7 · 07.S7, 09.S8) · supplier_payment (07.S7 · 09.S8) |
| `crm` | customer (08.S1, 08.S4 · 04.S4, 08.S1) · loyalty_program (08.S7 · 08.S4, 08.S6) · membership_tier (08.S7 · 08.S3, 08.S4) · point_ledger (04.S4, 08.S3 · 04.S4, 08.S3) · reward (08.S7 · 04.S4, 08.S3) · promotion (08.S7 · 04.S4, 08.S3) · voucher (08.S4, 08.S5 · 04.S4, 08.S3) · promotion_redemption (04.S4, 08.S3 · 08.S3, 08.S4) |
| `delivery` | aggregator_connection (01.S4 · 02.S7, 04.S1) · aggregator_menu_mapping (02.S7 · 04.S1) · aggregator_order (04.S1, 04.S2 · 04.S2) |
| `accounting` | gl_account (01.S4 · 01.S4, 09.S8) · posting_rule (01.S4 · 09.S8) · fiscal_period (01.S4, 09.S9 · 09.S8) · journal_entry (09.S8 · 09.S9) · journal_line (09.S8 · 09.S9) · expense (09.S8 · 09.S8) |

**Hasil cek:** 76 langkah (BP-01..BP-09) semuanya punya ≥1 entitas; 102 entitas semuanya ditulis dan dibaca oleh ≥1 langkah. Tidak ada entitas yatim.
