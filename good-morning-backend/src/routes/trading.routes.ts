import { Router } from 'express';
import { randomUUID } from 'crypto';
import { pool } from '../db/pool';
import { requireAuth, requireSection, requireManager } from '../middleware/auth';
import { claimRequest, check, date, method, month, number, route, text, today, transaction } from '../utils/http';
import { business, inventorySelect, pricedLines } from '../services/inventory';
import { notifyOwnerOfPayment } from '../services/paymentNotifications';
import { groceryPaymentService } from '../services/groceryPayment';
import { restaurantPaymentService } from '../services/restaurantPayment';
import { parsePaymentHistoryMethod } from '../services/paymentHistory';
/** One implementation keeps restaurant and grocery inventory rules consistent. */
export function tradingRouter(section: 'restaurant' | 'grocery') {
    const router = Router();
    router.use(requireAuth, requireSection(section));
    router.use((req, res, next) => {
        try {
            const scope = section === 'grocery'
                ? 'GROCERY'
                : business(req.query.business ?? req.body?.business);
            check(section === 'grocery' ? scope === 'GROCERY' : scope !== 'GROCERY', 'Wrong business for this section.', 403);
            res.locals.business = scope;
            next();
        }
        catch (error) {
            next(error);
        }
    });
    router.get('/', route(async (req, res) => {
        const scope = res.locals.business, day = date(req.query.date);
        const [products, sales, entries, adjustments] = await Promise.all([
            pool.query(inventorySelect, [scope, day]),
            pool.query(`SELECT s.*, COALESCE(json_agg(json_build_object('itemId',i.item_id,'name',i.name,'quantity',i.quantity,'unitPrice',i.unit_price)) FILTER (WHERE i.id IS NOT NULL),'[]') AS items
        FROM sales s LEFT JOIN sale_items i ON i.sale_id=s.id WHERE s.business=$1 AND s.date=$2 GROUP BY s.id ORDER BY s.created_at DESC`, [scope, day]),
            pool.query(`SELECT e.*,p.name,u.name AS reversed_by_name FROM stock_entries e
                JOIN business_products p ON p.id=e.product_id LEFT JOIN users u ON u.id=e.reversed_by
                WHERE p.business=$1 AND e.date=$2 ORDER BY e.created_at DESC`, [scope, day]),
            pool.query(`SELECT a.*,p.name,u.name AS recorded_by_name FROM stock_adjustments a
                JOIN business_products p ON p.id=a.product_id LEFT JOIN users u ON u.id=a.recorded_by
                WHERE p.business=$1 AND a.date=$2 ORDER BY a.created_at DESC`, [scope, day]),
        ]);
        res.json({ products: products.rows.map(p => ({ ...p, current_stock: Number(p.received) + Number(p.adjusted) - Number(p.sold) })), sales: sales.rows, entries: entries.rows, adjustments: adjustments.rows });
    }));
    router.get('/payment-history', route(async (req,res)=>{
        const period=req.query.month ? month(req.query.month) : null;
        const creditsOnly=req.query.creditsOnly==='true';
        const paymentMethod=parsePaymentHistoryMethod(section,req.query.paymentMethod);
        check(paymentMethod!==undefined,'Choose a supported payment method.');
        const result=await pool.query(`SELECT s.id,s.business,s.date,s.time,s.total,s.payment_method,s.cashier,COALESCE(s.credit_customer,st.name) AS credit_customer,s.created_at,
          CASE s.payment_method WHEN 'CREDIT' THEN COALESCE(s.credit_customer,st.name) WHEN 'STAFF_MEAL' THEN COALESCE(st.name,s.credit_customer) WHEN 'MEAL_CARD' THEN mc.customer_name END AS customer_name,
          CASE WHEN s.payment_method='CREDIT' THEN 'CREDIT' WHEN s.payment_method='STAFF_MEAL' THEN 'STAFF'
            WHEN s.payment_method='MEAL_CARD' AND NULLIF(TRIM(mc.customer_name),'') IS NOT NULL THEN 'MEAL_CARD' ELSE 'WALK_IN' END::text AS customer_type,
          CASE WHEN s.payment_method NOT IN ('CREDIT','STAFF_MEAL') THEN 'COMPLETED'
            WHEN COALESCE((SELECT SUM(cr.amount) FROM trading_credit_receipts cr WHERE cr.sale_id=s.id),0)>=s.total THEN 'PAID'
            WHEN COALESCE((SELECT SUM(cr.amount) FROM trading_credit_receipts cr WHERE cr.sale_id=s.id),0)>0 THEN 'PARTIALLY_PAID'
            ELSE 'PENDING' END::text AS payment_status,
          NULL::text AS failure_reason,
          GREATEST(s.total-COALESCE((SELECT SUM(cr.amount) FROM trading_credit_receipts cr WHERE cr.sale_id=s.id),0),0) AS credit_balance,
          COALESCE((SELECT SUM(cr.amount) FROM trading_credit_receipts cr WHERE cr.sale_id=s.id),0) AS credit_paid,
          COALESCE(json_agg(json_build_object('name',i.name,'quantity',i.quantity,'unitPrice',i.unit_price)) FILTER(WHERE i.id IS NOT NULL),'[]') AS items
          FROM sales s LEFT JOIN sale_items i ON i.sale_id=s.id
            LEFT JOIN restaurant_staff st ON st.id=s.restaurant_staff_id
            LEFT JOIN restaurant_meal_cards mc ON mc.id=s.meal_card_id
          WHERE s.business=$1 AND s.payment_method<>'PAYCHANGU'
            AND (NOT $3::boolean OR s.payment_method IN ('CREDIT','STAFF_MEAL'))
            AND ($2::text IS NULL OR to_char(s.date,'YYYY-MM')=$2)
            AND ($4::text IS NULL OR s.payment_method=$4)
          GROUP BY s.id,st.name,mc.customer_name
          UNION ALL
          SELECT COALESCE(a.sale_id,a.id) AS id,a.business,
            COALESCE((a.paid_at AT TIME ZONE 'Africa/Blantyre')::date,(a.created_at AT TIME ZONE 'Africa/Blantyre')::date) AS date,
            COALESCE(to_char(a.paid_at AT TIME ZONE 'Africa/Blantyre','HH24:MI'),to_char(a.created_at AT TIME ZONE 'Africa/Blantyre','HH24:MI')) AS time,
            a.amount AS total,'PAYCHANGU'::text AS payment_method,a.cashier,NULL::text AS credit_customer,a.created_at,
            NULL::text AS customer_name,'WALK_IN'::text AS customer_type,
            a.status AS payment_status,a.failure_reason,NULL::numeric AS credit_balance,NULL::numeric AS credit_paid,
            COALESCE((SELECT json_agg(json_build_object('name',si.name,'quantity',si.quantity,'unitPrice',si.unit_price)) FROM sale_items si WHERE si.sale_id=a.sale_id),a.items::json) AS items
          FROM ${section === 'grocery' ? 'grocery_payment_attempts' : 'restaurant_payment_attempts'} a
          WHERE a.business=$1 AND NOT $3::boolean AND ($4::text IS NULL OR $4='PAYCHANGU')
            AND ($2::text IS NULL OR to_char(COALESCE((a.paid_at AT TIME ZONE 'Africa/Blantyre')::date,(a.created_at AT TIME ZONE 'Africa/Blantyre')::date),'YYYY-MM')=$2)
          ORDER BY date DESC,time DESC,created_at DESC`,[res.locals.business,period,creditsOnly,paymentMethod]);
        res.json(result.rows);
    }));
    router.post('/credit-sales/:saleId/repayments', requireManager(section), route(async (req,res)=>{
        const amount=number(req.body.amount,'Repayment amount',0.01);
        const paymentMethod=text(req.body.paymentMethod,'Payment method');
        check(['CASH','AIRTEL_MONEY','TNM_MPAMBA','BANK','OTHER'].includes(paymentMethod),'Choose a supported repayment method.');
        const paymentDate=date(req.body.paymentDate);
        check(paymentDate<=today(),'Repayment date cannot be in the future.');
        const recorded=await transaction(async db=>{
            if(!await claimRequest(db,req.body.requestId,req.user!.id,`trading-credit:${req.params.saleId}`))return null;
            const sale=await db.query("SELECT id,total,credit_customer FROM sales WHERE id=$1 AND business=$2 AND payment_method IN ('CREDIT','STAFF_MEAL') AND status='COMPLETED' FOR UPDATE",[req.params.saleId,res.locals.business]);
            check(sale.rowCount,'Unpaid credit sale not found.',404);
            const prior=await db.query('SELECT COALESCE(SUM(amount),0) AS paid FROM trading_credit_receipts WHERE sale_id=$1',[req.params.saleId]);
            const balance=Math.round((Number(sale.rows[0].total)-Number(prior.rows[0].paid))*100)/100;
            check(balance>0,'This credit sale is already paid.',409);
            check(amount<=balance,'Repayment cannot exceed the remaining credit balance.');
            const receipt=await db.query(`INSERT INTO trading_credit_receipts(sale_id,business,amount,payment_method,payment_date,recorded_by,recorded_by_name)
              VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[req.params.saleId,res.locals.business,amount,paymentMethod,paymentDate,req.user!.id,req.user!.name]);
            return {id:receipt.rows[0].id,customer:sale.rows[0].credit_customer as string|null};
        });
        if(recorded) await notifyOwnerOfPayment({business:res.locals.business,amount,paymentMethod,paymentDate,reference:recorded.id,details:`Credit sale repayment${recorded.customer?` from ${recorded.customer}`:''} recorded by ${req.user!.name}`});
        res.json({ok:true});
    }));
    router.get('/status', route(async (req, res) => {
        const result = await pool.query(inventorySelect, [res.locals.business, date(req.query.date)]);
        const lowStock = result.rows
            .map(product => ({ name: product.name as string, unit: product.unit as string, currentStock: Number(product.received) + Number(product.adjusted) - Number(product.sold), lowStockLevel: Number(product.low_stock_level) }))
            .filter(product => product.currentStock <= product.lowStockLevel);
        res.json({ lowStockCount: lowStock.length, lowStock });
    }));
    if (section === 'grocery') {
        router.post('/payments/initiate', route(async (req, res) => {
            const result = await groceryPaymentService.initiate({
                amount: req.body.amount,
                items: req.body.items,
                requestId: req.body.requestId,
                userId: req.user!.id,
                cashier: req.user!.name,
            });
            res.json(result);
        }));
        router.get('/payments/:reference/status', route(async (req, res) => {
            const result = await groceryPaymentService.verifyAndPost(req.params.reference);
            const payment = await pool.query('SELECT reference,amount,network,status,sale_id,failure_reason FROM grocery_payment_attempts WHERE reference=$1 OR charge_id=$1', [req.params.reference]);
            check(payment.rowCount, 'Payment not found.', 404);
            res.json({ ...payment.rows[0], verification: result });
        }));
    }
    if (section === 'restaurant') {
        router.get('/staff', route(async (_req, res) => {
            const result = await pool.query('SELECT id,name,employee_code,position,phone,business FROM restaurant_staff WHERE business=$1 AND active=true ORDER BY name', [res.locals.business]);
            res.json(result.rows);
        }));
        router.get('/staff/manage', requireManager(section), route(async (_req, res) => {
            const result = await pool.query(`SELECT st.id,st.name,st.employee_code,st.position,st.phone,st.business,st.active,
                COALESCE(SUM(s.total-COALESCE((SELECT SUM(cr.amount) FROM trading_credit_receipts cr WHERE cr.sale_id=s.id),0)),0) AS outstanding_balance
                FROM restaurant_staff st LEFT JOIN sales s ON s.restaurant_staff_id=st.id AND s.payment_method='STAFF_MEAL' AND s.status='COMPLETED'
                WHERE st.business=$1 GROUP BY st.id ORDER BY st.active DESC,st.name`, [res.locals.business]);
            res.json(result.rows);
        }));
        router.post('/staff', requireManager(section), route(async (req, res) => {
            const b=req.body, id=typeof b.id==='string'&&b.id ? text(b.id,'Staff ID') : randomUUID();
            const name=text(b.name,'Staff name');
            const employeeCode=typeof b.employeeCode==='string'&&b.employeeCode.trim() ? b.employeeCode.trim().slice(0,80) : null;
            const position=typeof b.position==='string' ? b.position.trim().slice(0,120) : '';
            const phone=typeof b.phone==='string' ? b.phone.trim().slice(0,100) : '';
            if(b.id){
                const result=await pool.query(`UPDATE restaurant_staff SET name=$3,employee_code=$4,position=$5,phone=$6,updated_at=now()
                    WHERE id=$1 AND business=$2 RETURNING id`,[id,res.locals.business,name,employeeCode,position,phone]);
                check(result.rowCount,'Staff member not found.',404);
            } else {
                await pool.query('INSERT INTO restaurant_staff(id,business,name,employee_code,position,phone) VALUES($1,$2,$3,$4,$5,$6)',[id,res.locals.business,name,employeeCode,position,phone]);
            }
            res.json({id});
        }));
        router.delete('/staff/:id', requireManager(section), route(async (req,res)=>{
            const result=await pool.query('UPDATE restaurant_staff SET active=false,updated_at=now() WHERE id=$1 AND business=$2 AND active=true RETURNING id',[req.params.id,res.locals.business]);
            check(result.rowCount,'Active staff member not found.',404);
            res.json({ok:true});
        }));
        router.post('/staff/:id/activate', requireManager(section), route(async (req,res)=>{
            const result=await pool.query('UPDATE restaurant_staff SET active=true,updated_at=now() WHERE id=$1 AND business=$2 AND active=false RETURNING id',[req.params.id,res.locals.business]);
            check(result.rowCount,'Inactive staff member not found.',404);
            res.json({ok:true});
        }));
        router.get('/meal-cards/:id/history', route(async (req,res)=>{
            const card=await pool.query('SELECT id,customer_name FROM restaurant_meal_cards WHERE id=$1 AND business=$2',[req.params.id,res.locals.business]);
            check(card.rowCount,'Meal card customer not found.',404);
            const history=await pool.query(`SELECT s.id,s.date,s.time,s.total,s.cashier,
                COALESCE(json_agg(json_build_object('name',i.name,'quantity',i.quantity,'unitPrice',i.unit_price)) FILTER(WHERE i.id IS NOT NULL),'[]') AS items
                FROM sales s LEFT JOIN sale_items i ON i.sale_id=s.id
                WHERE s.meal_card_id=$1 AND s.business=$2 AND s.status='COMPLETED'
                GROUP BY s.id ORDER BY s.date DESC,s.time DESC,s.created_at DESC`,[req.params.id,res.locals.business]);
            res.json({customer:card.rows[0].customer_name,history:history.rows});
        }));
        router.post('/payments/initiate', route(async (req, res) => {
            const result = await restaurantPaymentService.initiate({
                business: res.locals.business,
                amount: req.body.amount,
                items: req.body.items,
                requestId: req.body.requestId,
                cashier: req.user!.name,
            });
            res.json(result);
        }));
        router.get('/payments/:reference/status', route(async (req, res) => {
            const result = await restaurantPaymentService.verifyAndPost(req.params.reference);
            const payment = await pool.query('SELECT reference,amount,network,status,sale_id,failure_reason FROM restaurant_payment_attempts WHERE reference=$1 OR charge_id=$1', [req.params.reference]);
            check(payment.rowCount, 'Payment not found.', 404);
            res.json({ ...payment.rows[0], verification: result });
        }));
        router.get('/meal-cards', route(async (_req, res) => {
            const result = await pool.query('SELECT id,customer_name,phone,balance,business,active,expires_at FROM restaurant_meal_cards WHERE business=$1 AND active=true AND (expires_at IS NULL OR expires_at>=CURRENT_DATE) ORDER BY customer_name', [res.locals.business]);
            res.json(result.rows);
        }));
        router.get('/meal-cards/manage', requireManager(section), route(async (_req, res) => {
            const result = await pool.query('SELECT id,customer_name,phone,balance,business,active,expires_at FROM restaurant_meal_cards WHERE business=$1 AND active=true ORDER BY customer_name', [res.locals.business]);
            res.json(result.rows);
        }));
        router.post('/meal-cards', requireManager(section), route(async (req, res) => {
            const b = req.body;
            const name = text(b.customerName, 'Customer name');
            const phone = typeof b.phone === 'string' ? b.phone.slice(0, 100) : '';
            const balance = number(b.balance, 'Prepaid amount');
            const periodMonths = number(b.periodMonths, 'Validity period', 1);
            check(Number.isInteger(periodMonths) && periodMonths <= 24, 'Validity period must be a whole number of months up to 24.');
            const card = await transaction(async db => {
                if (!await claimRequest(db, b.requestId, req.user!.id, `meal-card:${res.locals.business}`)) return null;
                const created = await db.query(`INSERT INTO restaurant_meal_cards(customer_name,phone,balance,default_charge,business,expires_at)
                    VALUES($1,$2,$3,0,$4,(CURRENT_DATE + ($5 * INTERVAL '1 month'))::date) RETURNING id`, [name, phone, balance, res.locals.business, periodMonths]);
                if (balance > 0) await db.query('INSERT INTO restaurant_meal_card_funding(meal_card_id,business,amount,date,recorded_by) VALUES($1,$2,$3,$4,$5)', [created.rows[0].id, res.locals.business, balance, today(), req.user!.name]);
                return { id: created.rows[0].id, amount: balance };
            });
            if (card?.amount) await notifyOwnerOfPayment({ business: res.locals.business, amount: card.amount, paymentMethod: 'PREPAID', paymentDate: today(), reference: card.id, details: `Initial meal card funding for ${name}` });
            res.json({ id: card?.id ?? null });
        }));
        router.post('/meal-cards/:id', requireManager(section), route(async (req, res) => {
            const b = req.body;
            const name = text(b.customerName, 'Customer name');
            const phone = typeof b.phone === 'string' ? b.phone.slice(0, 100) : '';
            const balance = number(b.balance, 'Prepaid balance');
            const expiresAt = date(b.expiresAt);
            await transaction(async db => {
                const current = await db.query('SELECT balance FROM restaurant_meal_cards WHERE id=$1 AND business=$2 AND active=true FOR UPDATE', [req.params.id, res.locals.business]);
                check(current.rowCount, 'Meal card not found.', 404);
                const difference = Math.round((balance - Number(current.rows[0].balance)) * 100) / 100;
                await db.query('UPDATE restaurant_meal_cards SET customer_name=$3,phone=$4,balance=$5,default_charge=0,expires_at=$6 WHERE id=$1 AND business=$2', [req.params.id, res.locals.business, name, phone, balance, expiresAt]);
                if (difference !== 0) await db.query('INSERT INTO restaurant_meal_card_adjustments(meal_card_id,business,amount,reason,date,recorded_by) VALUES($1,$2,$3,$4,$5,$6)', [req.params.id, res.locals.business, difference, text(b.balanceReason, 'Balance adjustment reason'), today(), req.user!.name]);
            });
            res.json({ ok: true });
        }));
        router.post('/meal-cards/:id/renew', requireManager(section), route(async (req, res) => {
            const periodMonths = req.body.periodMonths === undefined ? 1 : number(req.body.periodMonths, 'Renewal period', 1);
            check(Number.isInteger(periodMonths) && periodMonths <= 24, 'Renewal period must be a whole number of months up to 24.');
            const result = await pool.query(`UPDATE restaurant_meal_cards SET expires_at=(GREATEST(COALESCE(expires_at,CURRENT_DATE),CURRENT_DATE) + ($3 * INTERVAL '1 month'))::date
                WHERE id=$1 AND business=$2 AND active=true RETURNING expires_at`, [req.params.id, res.locals.business, periodMonths]);
            check(result.rowCount, 'Meal card not found.', 404);
            res.json({ expiresAt: result.rows[0].expires_at });
        }));
        router.delete('/meal-cards/:id', requireManager(section), route(async (req, res) => {
            const result = await pool.query('UPDATE restaurant_meal_cards SET active=false WHERE id=$1 AND business=$2 AND active=true RETURNING id', [req.params.id, res.locals.business]);
            check(result.rowCount, 'Meal card not found.', 404);
            res.json({ ok: true });
        }));
    }
    router.post('/products', requireManager(section), route(async (req, res) => {
        const b = req.body, id = b.id || randomUUID(), scope = res.locals.business;
        const values = [id, scope, text(b.name, 'Product name'), typeof b.category === 'string' ? b.category.slice(0, 100) : '', text(b.unit, 'Selling unit'), number(b.sellingPrice, 'Selling price'), number(b.buyingPrice ?? 0, 'Order price'), number(b.lowStockLevel ?? 0, 'Low stock level')];
        if (b.id) {
            const result = await pool.query(`UPDATE business_products SET name=$3,category=$4,unit=$5,selling_price=$6,buying_price=$7,low_stock_level=$8 WHERE id=$1 AND business=$2 AND archived_at IS NULL RETURNING id`, values);
            check(result.rowCount, 'Product not found.', 404);
        }
        else
            await pool.query('INSERT INTO business_products(id,business,name,category,unit,selling_price,buying_price,low_stock_level) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', values);
        res.json({ id });
    }));
    router.delete('/products/:id', requireManager(section), route(async (req, res) => {
        const result = await pool.query('UPDATE business_products SET archived_at=now() WHERE id=$1 AND business=$2 AND archived_at IS NULL RETURNING id', [req.params.id, res.locals.business]);
        check(result.rowCount, 'Product not found.', 404);
        res.json({ ok: true });
    }));
    router.post('/stock', requireManager(section), route(async (req, res) => {
        const b = req.body, day = date(b.date), quantity = number(b.quantity, 'Quantity', 0.01);
        if (section === 'grocery') check(Number.isInteger(quantity), 'Grocery stock quantities must be whole numbers.');
        check(day <= today(), 'Stock cannot be received in the future.');
        const entry = await transaction(async (db) => {
            if (!await claimRequest(db, b.requestId, req.user!.id, `stock:${res.locals.business}`))
                return;
            const product = await db.query('SELECT id FROM business_products WHERE id::text=$1 AND business=$2 AND archived_at IS NULL FOR UPDATE', [b.productId, res.locals.business]);
            check(product.rowCount, 'Product not found.', 404);
            const result = await db.query('INSERT INTO stock_entries(product_id,date,quantity,notes) VALUES ($1,$2,$3,$4) RETURNING id', [b.productId, day, quantity, typeof b.notes === 'string' ? b.notes.slice(0, 2000) : '']);
            return result.rows[0].id as string;
        });
        res.json({ id: entry ?? null });
    }));
    router.post('/stock/adjustments', requireManager(section), route(async (req,res)=>{
        const b=req.body, day=date(b.date), desired=number(b.quantity,'New stock quantity',0);
        const reason=text(b.reason,'Adjustment reason');
        check(day<=today(),'Stock cannot be adjusted in the future.');
        if(section==='grocery')check(Number.isInteger(desired),'Grocery stock quantities must be whole numbers.');
        const adjustment=await transaction(async db=>{
            if(!await claimRequest(db,b.requestId,req.user!.id,`stock-adjustment:${res.locals.business}`))return null;
            const product=await db.query('SELECT id FROM business_products WHERE id::text=$1 AND business=$2 AND archived_at IS NULL FOR UPDATE',[b.productId,res.locals.business]);
            check(product.rowCount,'Product not found.',404);
            const inventory=await db.query(inventorySelect,[res.locals.business,day]);
            const row=inventory.rows.find(item=>item.id===b.productId);
            check(row,'Product not found.',404);
            const current=Number(row.received)+Number(row.adjusted)-Number(row.sold), delta=Math.round((desired-current)*100)/100;
            check(delta!==0,'The new quantity matches the current stock.');
            const later=await db.query(`WITH checkpoints(day) AS (
                    SELECT $2::date
                    UNION SELECT date FROM stock_entries WHERE product_id=$1 AND date>$2 AND reversed_at IS NULL
                    UNION SELECT date FROM stock_adjustments WHERE product_id=$1 AND date>$2
                    UNION SELECT s.date FROM sales s JOIN sale_items i ON i.sale_id=s.id WHERE i.item_id=$1::text AND s.inventory_tracked AND s.status='COMPLETED' AND s.date>$2
                ) SELECT MIN(
                    (SELECT COALESCE(SUM(e.quantity),0) FROM stock_entries e WHERE e.product_id=$1 AND e.date<=checkpoints.day AND e.reversed_at IS NULL)
                    +(SELECT COALESCE(SUM(a.quantity_delta),0) FROM stock_adjustments a WHERE a.product_id=$1 AND a.date<=checkpoints.day)
                    -(SELECT COALESCE(SUM(i.quantity),0) FROM sale_items i JOIN sales s ON s.id=i.sale_id WHERE i.item_id=$1::text AND s.inventory_tracked AND s.status='COMPLETED' AND s.date<=checkpoints.day)
                    +$3::numeric
                ) AS minimum_balance FROM checkpoints`,[b.productId,day,delta]);
            check(Number(later.rows[0]?.minimum_balance??0)>=0,'This adjustment would make a later recorded stock balance negative.');
            const inserted=await db.query('INSERT INTO stock_adjustments(product_id,date,quantity_delta,reason,recorded_by) VALUES($1,$2,$3,$4,$5) RETURNING id',[b.productId,day,delta,reason,req.user!.id]);
            return {id:inserted.rows[0].id,delta};
        });
        res.json({id:adjustment?.id??null,delta:adjustment?.delta??null});
    }));
    router.post('/stock/:id/reverse', requireManager(section), route(async (req, res) => {
        const reason = text(req.body.reason, 'Reversal reason');
        const reversed = await transaction(async db => {
            const entry = await db.query(`SELECT e.id,e.product_id,e.date,e.reversed_at
                FROM stock_entries e JOIN business_products p ON p.id=e.product_id
                WHERE e.id=$1 AND p.business=$2 FOR UPDATE OF p,e`, [req.params.id, res.locals.business]);
            check(entry.rowCount, 'Stock receipt not found.', 404);
            const { id, product_id: productId, date: entryDate } = entry.rows[0];
            if (entry.rows[0].reversed_at) return id as string;
            const balance = await db.query(`WITH checkpoints(day) AS (
                    SELECT $2::date
                    UNION SELECT date FROM stock_entries WHERE product_id=$1 AND date >= $2 AND reversed_at IS NULL AND id<>$3
                    UNION SELECT date FROM stock_adjustments WHERE product_id=$1 AND date >= $2
                    UNION SELECT s.date FROM sales s JOIN sale_items i ON i.sale_id=s.id
                        WHERE i.item_id=$1::text AND s.inventory_tracked AND s.status='COMPLETED' AND s.date >= $2
                )
                SELECT MIN(
                    (SELECT COALESCE(SUM(e.quantity),0) FROM stock_entries e WHERE e.product_id=$1 AND e.date<=checkpoints.day AND e.reversed_at IS NULL AND e.id<>$3)
                    +(SELECT COALESCE(SUM(a.quantity_delta),0) FROM stock_adjustments a WHERE a.product_id=$1 AND a.date<=checkpoints.day)
                    -(SELECT COALESCE(SUM(i.quantity),0) FROM sale_items i JOIN sales s ON s.id=i.sale_id
                        WHERE i.item_id=$1::text AND s.inventory_tracked AND s.status='COMPLETED' AND s.date<=checkpoints.day)
                ) AS minimum_balance FROM checkpoints`, [productId, entryDate, id]);
            check(Number(balance.rows[0]?.minimum_balance ?? 0) >= 0, 'This receipt cannot be reversed because recorded sales depend on its stock.');
            const result = await db.query(`UPDATE stock_entries SET reversed_at=now(),reversed_by=$2,reversal_reason=$3
                WHERE id=$1 AND reversed_at IS NULL RETURNING id`, [id, req.user!.id, reason]);
            check(result.rowCount, 'This stock receipt has already been reversed.', 409);
            return result.rows[0].id as string;
        });
        res.json({ id: reversed });
    }));
    router.post('/sales', route(async (req, res) => {
        check(req.user!.role !== 'ACCOUNTANT', 'This account has read-only sales access.', 403);
        const day = date(req.body.date), scope = res.locals.business;
        const payment = req.body.paymentMethod==='STAFF_MEAL'
            ? (check(section==='restaurant','Staff meals are only available in the restaurant.'),'STAFF_MEAL')
            : method(req.body.paymentMethod);
        // Historical entry can consume stock needed by later sales. Sell on today's date;
        // dated history remains available for review.
        check(day === today(), "Sales must be recorded for today's date.");
        const sale = await transaction(async (db) => {
            if (!await claimRequest(db, req.body.requestId, req.user!.id, `sale:${scope}`))
                return null;
            const lines = await pricedLines(db, scope, day, req.body.items);
            const calculatedTotal = Math.round(lines.reduce((sum, line) => sum + Math.round(line.quantity * line.unitPrice * 100), 0)) / 100;
            const total = calculatedTotal;
            let mealCardId: string | null = null;
            let restaurantStaffId: string | null = null;
            const creditCustomer = payment === 'CREDIT' ? text(req.body.creditCustomer, 'Credit customer') : null;
            if(payment==='STAFF_MEAL'){
                check(section==='restaurant'&&typeof req.body.staffId==='string','Select the staff member who ate.');
                const staff=await db.query('SELECT id FROM restaurant_staff WHERE id=$1 AND business=$2 AND active=true FOR UPDATE',[req.body.staffId,scope]);
                check(staff.rowCount,'Active staff member not found.',404);
                restaurantStaffId=staff.rows[0].id;
            }
            if (payment === 'MEAL_CARD') {
                check(section === 'restaurant' && typeof req.body.mealCardId === 'string', 'Select a restaurant meal card.');
                const card = await db.query('SELECT id,balance FROM restaurant_meal_cards WHERE id=$1 AND business=$2 AND active=true AND (expires_at IS NULL OR expires_at>=CURRENT_DATE) FOR UPDATE', [req.body.mealCardId, scope]);
                check(card.rowCount, 'Meal card not found.', 404);
                check(Number(card.rows[0].balance) >= total, 'Meal card has insufficient prepaid balance.');
                mealCardId = card.rows[0].id;
                await db.query('UPDATE restaurant_meal_cards SET balance=balance-$2 WHERE id=$1', [mealCardId, total]);
            }
            const result = await db.query(`INSERT INTO sales(business,date,time,total,payment_method,cashier,inventory_tracked,meal_card_id,credit_customer,restaurant_staff_id)
        VALUES ($1,$2,to_char(now() AT TIME ZONE 'Africa/Blantyre','HH24:MI'),$3,$4,$5,true,$6,$7,$8) RETURNING id`, [scope, day, total, payment, req.user!.name, mealCardId, creditCustomer,restaurantStaffId]);
            for (const line of lines)
                await db.query('INSERT INTO sale_items(sale_id,item_id,name,quantity,unit_price) VALUES ($1,$2,$3,$4,$5)', [result.rows[0].id, line.itemId, line.name, line.quantity, line.unitPrice]);
            return { id: result.rows[0].id, amount: total };
        });
        if (sale && payment !== 'CREDIT' && payment !== 'STAFF_MEAL' && payment !== 'MEAL_CARD') {
            await notifyOwnerOfPayment({ business: scope, amount: sale.amount, paymentMethod: payment, paymentDate: day, reference: sale.id, details: `Sale recorded by ${req.user!.name}` });
        }
        res.json({ id: sale?.id ?? null });
    }));
    router.delete('/sales/:id', requireManager(section), route(async (req, res) => {
        const configuredKey = process.env.SALE_ERASE_KEY;
        check(!!configuredKey && typeof req.query.key === 'string' && req.query.key === configuredKey, 'The sale erase key is missing or incorrect.', 403);
        await transaction(async db => {
            const sale = await db.query('SELECT id,meal_card_id,total FROM sales WHERE id=$1 AND business=$2 FOR UPDATE', [req.params.id, res.locals.business]);
            check(sale.rowCount, 'Sale not found.', 404);
            if (sale.rows[0].meal_card_id) await db.query('UPDATE restaurant_meal_cards SET balance=balance+$2 WHERE id=$1', [sale.rows[0].meal_card_id, sale.rows[0].total]);
            await db.query('DELETE FROM sales WHERE id=$1', [req.params.id]);
        });
        res.json({ ok: true });
    }));
    return router;
}
