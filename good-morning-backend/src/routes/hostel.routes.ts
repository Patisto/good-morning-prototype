import { Router } from 'express';
import { randomUUID } from 'crypto';
import { ensureRentCharges, rentAccount } from '../services/rent';
import { notifyOwnerOfPayment } from '../services/paymentNotifications';
import { normalizeMalawiPhone } from '../services/phone';
import { reflowTenantRentBalances } from '../services/rentPaymentAllocation';
import { pool } from '../db/pool';
import { requireAuth, requireSection, requireManager } from '../middleware/auth';
import { claimRequest, check, date, method, month, number, route, text, today, transaction } from '../utils/http';
const router = Router();
router.use(requireAuth, requireSection('hostel'));
const manage = requireManager('hostel');
router.get('/status', route(async (req, res) => {
    const period = month(req.query.month);
    const result = await pool.query(`WITH balances AS (
        SELECT c.expected_amount,c.opening_balance,COALESCE(SUM(p.amount) FILTER (WHERE p.reversed_at IS NULL),0) AS paid
        FROM rent_charges c LEFT JOIN rent_receipts p ON p.charge_id=c.id
        WHERE c.month=$1 GROUP BY c.id
    ), eligible AS (
        SELECT id FROM tenants WHERE deleted_at IS NULL AND to_char(move_in_date,'YYYY-MM') <= $1
            AND (checkout_date IS NULL OR to_char(checkout_date,'YYYY-MM') >= $1)
    )
    SELECT COUNT(*) FILTER (WHERE opening_balance+paid-expected_amount<0)::int AS owing_count,
        COALESCE(SUM(GREATEST(expected_amount-opening_balance-paid,0)),0) AS outstanding,
        (SELECT COUNT(*)::int FROM eligible e WHERE NOT EXISTS (
            SELECT 1 FROM rent_charges c WHERE c.tenant_id=e.id AND c.month=$1
        )) AS missing_charge_count
    FROM balances`, [period]);
    res.json(result.rows[0]);
}));
router.get('/applications', manage, route(async (_req,res)=>{ const result=await pool.query("SELECT * FROM tenant_applications ORDER BY CASE status WHEN 'PENDING' THEN 0 ELSE 1 END,created_at DESC"); res.json(result.rows); }));
async function approveApplication(db: import('pg').PoolClient, id: string, requestedRoom?: string) {
    const app=await db.query("SELECT * FROM tenant_applications WHERE id=$1 AND status='PENDING' FOR UPDATE",[id]);
    check(app.rowCount,'Pending application not found.',404);
    const preferred=requestedRoom || app.rows[0].preferred_room_id;
    const rooms=await db.query(`SELECT r.*,(SELECT COUNT(*)::int FROM tenants t WHERE t.room_id=r.id AND t.deleted_at IS NULL AND t.checkout_date IS NULL) AS occupants
      FROM rooms r WHERE r.archived_at IS NULL AND ($1::text IS NULL OR r.id=$1) ORDER BY (r.id=$1) DESC,r.identifier FOR UPDATE`,[preferred]);
    const room=rooms.rows.find(r=>r.occupants<r.capacity);
    check(room,'No available room for this application.');
    const a=app.rows[0].applicant, idTenant=randomUUID();
    const map:Record<string,string>={firstName:'first_name',middleName:'middle_name',lastName:'last_name',gender:'gender',dateOfBirth:'date_of_birth',phone:'phone',altPhone:'alt_phone',email:'email',homeDistrict:'home_district',homeAddress:'home_address',emergencyContactName:'emergency_contact_name',emergencyContactPhone:'emergency_contact_phone',emergencyContactRelationship:'emergency_contact_relationship',institution:'institution',programme:'programme',faculty:'faculty',department:'department',yearOfStudy:'year_of_study',regNumber:'reg_number',academicYear:'academic_year'};
    const keys=Object.keys(map).filter(k=>a[k]!==undefined&&a[k]!==null&&a[k]!=='');
    const cols=['id','room_id','move_in_date','monthly_amount','agreement_status','agreement_signature',...keys.map(k=>map[k])];
    const values:unknown[]=[idTenant,room.id,today(),(await db.query('SELECT amount FROM room_rates WHERE room_id=$1 AND effective_month <= $2 ORDER BY effective_month DESC LIMIT 1',[room.id,today().slice(0,7)])).rows[0]?.amount??0,'SIGNED',app.rows[0].agreement_signature||`PUBLIC_ACCEPTED:${app.rows[0].agreement_accepted_at.toISOString()}`,...keys.map(k=>a[k])];
    await db.query(`INSERT INTO tenants(${cols.join(',')}) VALUES(${values.map((_,i)=>`$${i+1}`).join(',')})`,values);
    await db.query('INSERT INTO tenant_room_history(tenant_id,effective_month,room_id) VALUES($1,$2,$3)',[idTenant,today().slice(0,7),room.id]);
    await db.query("UPDATE tenant_applications SET status='APPROVED',reviewed_at=now() WHERE id=$1",[id]);
    return idTenant;
}
router.post('/applications/:id/approve',manage,route(async(req,res)=>{const id=await transaction(db=>approveApplication(db,req.params.id,req.body.roomId));res.json({ok:true,id});}));
router.post('/applications/:id/deny',manage,route(async(req,res)=>{const result=await pool.query("UPDATE tenant_applications SET status='DENIED',reviewed_at=now() WHERE id=$1 AND status='PENDING' RETURNING id",[req.params.id]);check(result.rowCount,'Pending application not found.',404);res.json({ok:true});}));
router.delete('/applications/:id',manage,route(async(req,res)=>{const result=await pool.query('DELETE FROM tenant_applications WHERE id=$1 RETURNING id',[req.params.id]);check(result.rowCount,'Application not found.',404);res.json({ok:true});}));
router.post('/applications/approve-all',manage,route(async(_req,res)=>{const ids=(await pool.query("SELECT id FROM tenant_applications WHERE status='PENDING' ORDER BY created_at,id")).rows.map(r=>r.id as string);const result=await transaction(async db=>{let approved=0;for(const id of ids){try{await approveApplication(db,id);approved++;}catch(e){if((e as {status?:number}).status===404)continue;throw e;}}return approved;});res.json({approved:result});}));
router.get('/', route(async (req, res) => {
    const period = month(req.query.month);
    const [rooms, tenants, charges, settings, units] = await Promise.all([
        pool.query(`SELECT r.*, u.name AS housing_unit, (SELECT COUNT(*)::int FROM tenants t WHERE t.room_id=r.id AND t.deleted_at IS NULL AND t.checkout_date IS NULL) AS occupants,
      COALESCE((SELECT amount FROM room_rates WHERE room_id=r.id AND effective_month <= $1 ORDER BY effective_month DESC LIMIT 1),0) AS monthly_price
      FROM rooms r JOIN housing_units u ON u.id=r.housing_unit_id WHERE r.archived_at IS NULL ORDER BY u.name,r.identifier`, [period]),
        pool.query('SELECT * FROM tenants WHERE deleted_at IS NULL ORDER BY last_name,first_name'),
        pool.query(`SELECT c.*,t.checkout_date, COALESCE(SUM(p.amount) FILTER (WHERE p.reversed_at IS NULL),0) AS amount_paid FROM rent_charges c
      JOIN tenants t ON t.id=c.tenant_id LEFT JOIN rent_receipts p ON p.charge_id=c.id WHERE c.month=$1 GROUP BY c.id,t.checkout_date`, [period]),
        pool.query('SELECT default_monthly_price FROM hostel_settings WHERE id=true'),
        pool.query('SELECT id,name FROM housing_units ORDER BY name'),
    ]);
    res.json({ units: units.rows, rooms: rooms.rows, tenants: tenants.rows, charges: charges.rows, defaultPrice: Number(settings.rows[0].default_monthly_price) });
}));
router.post('/units', manage, route(async (req, res) => {
    const name = text(req.body.name, 'Unit name');
    const id = req.body.id ? text(req.body.id, 'Unit ID') : randomUUID();
    await transaction(async (db) => {
        if (req.body.id) {
            const unit = await db.query('UPDATE housing_units SET name=$2 WHERE id::text=$1 RETURNING id', [id, name]);
            check(unit.rowCount, 'Housing unit not found.', 404);
            await db.query('UPDATE rooms SET housing_unit=$2,updated_at=now() WHERE housing_unit_id::text=$1', [id, name]);
        }
        else
            await db.query('INSERT INTO housing_units(id,name) VALUES ($1,$2)', [id, name]);
    });
    res.json({ id });
}));
router.get('/rent-quote', route(async (req, res) => {
    const account = await rentAccount(pool, text(req.query.tenantId, 'Tenant'), month(req.query.month));
    res.json(account);
}));
router.post('/payments', manage, route(async (req, res) => {
    const tenantId = text(req.body.tenantId, 'Tenant'), period = month(req.body.month);
    const amount = number(req.body.amount, 'Payment', 0.01), paymentDate = date(req.body.paymentDate);
    const paymentMethod = method(req.body.paymentMethod);
    check(paymentDate <= today(), 'Payment date cannot be in the future.');
    const payment = await transaction(async (db) => {
        if (!await claimRequest(db, req.body.requestId, req.user!.id, `rent:${tenantId}:${period}`))
            return null;
        await ensureRentCharges(db, tenantId, period);
        await rentAccount(db, tenantId, period, true);
        const charge = await db.query('SELECT id FROM rent_charges WHERE tenant_id=$1 AND month=$2 FOR UPDATE', [tenantId, period]);
        const receipt = await db.query('INSERT INTO rent_receipts(charge_id,amount,payment_method,payment_date,recorded_by) VALUES ($1,$2,$3,$4,$5) RETURNING id', [charge.rows[0].id, amount, paymentMethod, paymentDate, req.user!.id]);
        await reflowTenantRentBalances(db, tenantId);
        const tenant = await db.query('SELECT first_name,last_name FROM tenants WHERE id=$1', [tenantId]);
        return { id: receipt.rows[0].id, details: `${tenant.rows[0].first_name} ${tenant.rows[0].last_name} · rent ${period}` };
    });
    if (payment) await notifyOwnerOfPayment({ business: 'HOSTEL', amount, paymentMethod, paymentDate, reference: payment.id, details: payment.details });
    res.json({ ok: true });
}));
router.post('/settings', manage, route(async (req, res) => {
    const price = number(req.body.defaultPrice, 'Default monthly rent');
    await pool.query('UPDATE hostel_settings SET default_monthly_price=$1 WHERE id=true', [price]);
    res.json({ ok: true });
}));
router.post('/rooms', manage, route(async (req, res) => {
    const b = req.body;
    const id = b.id ? text(b.id, 'Room ID') : randomUUID();
    const capacity = number(b.capacity, 'Capacity', 1);
    check(Number.isInteger(capacity), 'Capacity must be a whole number.');
    const price = number(b.monthlyPrice, 'Monthly rent');
    const effective = month(b.effectiveMonth);
    check(effective >= today().slice(0, 7), 'Price changes must apply to this month or a future month.');
    const unitId = text(b.housingUnitId, 'Housing unit'), identifier = text(b.identifier, 'Room name');
    await transaction(async (db) => {
        const unit = await db.query('SELECT id,name FROM housing_units WHERE id::text=$1 FOR SHARE', [unitId]);
        check(unit.rowCount, 'Select an existing housing unit.');
        const housingUnit = unit.rows[0].name;
        if (b.id) {
            const existing = await db.query('SELECT id FROM rooms WHERE id=$1 AND archived_at IS NULL FOR UPDATE', [id]);
            check(existing.rowCount, 'Room not found.', 404);
            const count = await db.query('SELECT COUNT(*)::int AS n FROM tenants WHERE room_id=$1 AND deleted_at IS NULL AND checkout_date IS NULL', [id]);
            check(capacity >= count.rows[0].n, 'Capacity cannot be lower than current occupancy.');
            await db.query('UPDATE rooms SET housing_unit=$2,identifier=$3,label=$3,capacity=$4,housing_unit_id=$5,updated_at=now() WHERE id=$1', [id, housingUnit, identifier, capacity, unitId]);
        }
        else {
            await db.query("INSERT INTO rooms(id,housing_unit,identifier,label,type,capacity,housing_unit_id) VALUES ($1,$2,$3,$3,'SINGLE',$4,$5)", [id, housingUnit, identifier, capacity, unitId]);
        }
        await db.query('INSERT INTO room_rates(room_id,effective_month,amount) VALUES ($1,$2,$3) ON CONFLICT(room_id,effective_month) DO UPDATE SET amount=EXCLUDED.amount', [id, effective, price]);
    });
    res.json({ id });
}));
router.post('/rooms/batch-price', manage, route(async (req, res) => {
    const ids = req.body.roomIds;
    check(Array.isArray(ids) && ids.length > 0 && ids.length <= 500 && ids.every(id => typeof id === 'string'), 'Select between 1 and 500 rooms.');
    const price = number(req.body.monthlyPrice, 'Monthly rent'), effective = month(req.body.effectiveMonth);
    check(effective >= today().slice(0, 7), 'Price changes must apply to this month or a future month.');
    await transaction(async (db) => {
        const rooms = await db.query('SELECT id FROM rooms WHERE id=ANY($1::text[]) AND archived_at IS NULL ORDER BY id FOR UPDATE', [ids]);
        check(rooms.rowCount === new Set(ids).size, 'One or more rooms are unavailable.');
        await db.query(`INSERT INTO room_rates(room_id,effective_month,amount) SELECT unnest($1::text[]),$2,$3
      ON CONFLICT(room_id,effective_month) DO UPDATE SET amount=EXCLUDED.amount`, [Array.from(new Set(ids)), effective, price]);
    });
    res.json({ ok: true });
}));
router.delete('/rooms/:id', manage, route(async (req, res) => {
    await transaction(async (db) => {
        const room = await db.query('SELECT id FROM rooms WHERE id=$1 AND archived_at IS NULL FOR UPDATE', [req.params.id]);
        check(room.rowCount, 'Room not found.', 404);
        const occupied = await db.query('SELECT id FROM tenants WHERE room_id=$1 AND deleted_at IS NULL AND checkout_date IS NULL', [req.params.id]);
        check(!occupied.rowCount, 'Move or check out all tenants before deleting this room.');
        await db.query('UPDATE rooms SET archived_at=now() WHERE id=$1', [req.params.id]);
    });
    res.json({ ok: true });
}));
// Explicit whitelist preserves the complete tenant profile without accepting arbitrary SQL fields.
const profileFields = ['middleName', 'gender', 'dateOfBirth', 'altPhone', 'email', 'homeDistrict', 'homeAddress', 'emergencyContactName', 'emergencyContactPhone', 'emergencyContactRelationship', 'institution', 'programme', 'faculty', 'department', 'yearOfStudy', 'regNumber', 'academicYear'] as const;
const snake = (key: string) => key.replace(/[A-Z]/g, c => '_' + c.toLowerCase());
router.post('/tenants', manage, route(async (req, res) => {
    const b = req.body, id = b.id || randomUUID();
    const first = text(b.firstName, 'First name'), last = text(b.lastName, 'Last name'), phone = text(b.phone, 'Phone');
    const phoneNormalized = normalizeMalawiPhone(phone);
    const roomId = text(b.roomId, 'Room'), moveIn = date(b.moveInDate);
    check(moveIn <= today(), 'Move-in cannot be in the future.');
    check(['PENDING', 'SIGNED', 'EXPIRED'].includes(b.agreementStatus), 'Invalid agreement status.');
    const deposit = number(b.deposit ?? 0, 'Deposit');
    await transaction(async (db) => {
        // Lock the tenant before rooms so simultaneous moves of the same tenant serialize.
        let previousRoom: string | undefined;
        if (b.id) {
            const current = await db.query('SELECT * FROM tenants WHERE id=$1 AND deleted_at IS NULL AND checkout_date IS NULL FOR UPDATE', [id]);
            check(current.rowCount, 'Active tenant not found.', 404);
            check(current.rows[0].move_in_date === moveIn, 'Move-in date cannot be changed after registration.');
            previousRoom = current.rows[0].room_id;
        }
        const duplicate = await db.query('SELECT id FROM tenants WHERE phone_normalized=$1 AND id<>$2 AND deleted_at IS NULL AND checkout_date IS NULL', [phoneNormalized, id]);
        check(!duplicate.rowCount, 'That phone number is already registered to another active tenant.', 409);
        const room = await db.query('SELECT * FROM rooms WHERE id=$1 AND archived_at IS NULL FOR UPDATE', [roomId]);
        check(room.rowCount, 'Room not found.', 404);
        const occupancy = await db.query('SELECT COUNT(*)::int AS n FROM tenants WHERE room_id=$1 AND id<>$2 AND deleted_at IS NULL AND checkout_date IS NULL', [roomId, id]);
        check(occupancy.rows[0].n < room.rows[0].capacity, 'That room is full.');
        const rate = await db.query('SELECT amount FROM room_rates WHERE room_id=$1 AND effective_month <= $2 ORDER BY effective_month DESC LIMIT 1', [roomId, today().slice(0, 7)]);
        const values: unknown[] = [id, first, last, phone, roomId, moveIn, rate.rows[0]?.amount ?? 0, deposit, b.agreementStatus];
        const columns = ['id', 'first_name', 'last_name', 'phone', 'room_id', 'move_in_date', 'monthly_amount', 'deposit', 'agreement_status'];
        for (const field of profileFields) {
            columns.push(snake(field));
            const value = b[field] === '' || b[field] === undefined ? null : b[field];
            if (field === 'dateOfBirth' && value !== null)
                date(value);
            if (field === 'yearOfStudy' && value !== null)
                check(Number.isInteger(value) && value > 0, 'Invalid year of study.');
            if (field !== 'yearOfStudy' && value !== null)
                check(typeof value === 'string' && value.length <= 500, `Invalid ${field}.`);
            values.push(value);
        }
        await db.query(`INSERT INTO tenants(${columns.join(',')}) VALUES (${values.map((_, i) => '$' + (i + 1)).join(',')})
      ON CONFLICT(id) DO UPDATE SET ${columns.slice(1).map(c => `${c}=EXCLUDED.${c}`).join(',')},updated_at=now()`, values);
        if (previousRoom !== roomId)
            await db.query('INSERT INTO tenant_room_history(tenant_id,effective_month,room_id) VALUES ($1,$2,$3) ON CONFLICT(tenant_id,effective_month) DO UPDATE SET room_id=EXCLUDED.room_id', [id, b.id ? today().slice(0, 7) : moveIn.slice(0, 7), roomId]);
    });
    res.json({ id });
}));
router.post('/tenants/:id/checkout', manage, route(async (req, res) => {
    const end = date(req.body.date);
    check(end === today(), 'Checkouts must be recorded for today.');
    const result = await pool.query('UPDATE tenants SET checkout_date=$2,updated_at=now() WHERE id=$1 AND checkout_date IS NULL AND move_in_date <= $2 RETURNING id', [req.params.id, end]);
    check(result.rowCount, 'Active tenant not found or checkout is before move-in.', 400);
    res.json({ ok: true });
}));
router.delete('/tenants/:id/personal-data', manage, route(async (req,res)=>{
    const result=await pool.query(`UPDATE tenants SET first_name='Former',middle_name=NULL,last_name='Tenant',gender=NULL,date_of_birth=NULL,
      phone=NULL,phone_normalized=NULL,alt_phone=NULL,email=NULL,home_district=NULL,home_address=NULL,
      emergency_contact_name=NULL,emergency_contact_phone=NULL,emergency_contact_relationship=NULL,
      institution=NULL,programme=NULL,faculty=NULL,department=NULL,year_of_study=NULL,reg_number=NULL,
      academic_year=NULL,updated_at=now() WHERE id=$1 AND checkout_date IS NOT NULL RETURNING id`,[req.params.id]);
    check(result.rowCount,'Tenant must be checked out before personal data can be removed.',400);
    res.json({ok:true});
}));
router.post('/charges', manage, route(async (req, res) => {
    const period = month(req.body.month);
    check(period <= today().slice(0, 7), 'Generate rent for the current or a previous month.');
    await transaction(async db => {
        const tenants = await db.query(`SELECT id FROM tenants WHERE deleted_at IS NULL AND to_char(move_in_date,'YYYY-MM') <= $1
            AND (checkout_date IS NULL OR to_char(checkout_date,'YYYY-MM') >= $1) ORDER BY id`, [period]);
        for (const tenant of tenants.rows) await ensureRentCharges(db, tenant.id, period);
    });
    res.json({ ok: true });
}));
router.get('/charges/:id/receipts', route(async (req, res) => {
    const result = await pool.query(`SELECT r.*,u.name AS reversed_by_name FROM rent_receipts r
        LEFT JOIN users u ON u.id=r.reversed_by WHERE r.charge_id=$1 ORDER BY r.payment_date,r.created_at`, [req.params.id]);
    res.json({ receipts: result.rows });
}));
router.get('/payment-history', route(async (req,res)=>{
    const period=req.query.month ? month(req.query.month) : null;
    const result=await pool.query(`SELECT r.id,r.payment_date,r.payment_method,r.amount,r.reversed_at,r.reversal_reason,
      c.id AS charge_id,c.month,t.id AS tenant_id,t.first_name,t.last_name,t.phone,u.name AS recorded_by_name
      FROM rent_receipts r JOIN rent_charges c ON c.id=r.charge_id JOIN tenants t ON t.id=c.tenant_id
      LEFT JOIN users u ON u.id=r.recorded_by WHERE ($1::text IS NULL OR c.month=$1)
      ORDER BY r.payment_date DESC,r.created_at DESC`,[period]);
    res.json(result.rows);
}));
router.post('/charges/:id/receipts/:receiptId/reverse', manage, route(async (req, res) => {
    const reason = text(req.body.reason, 'Reversal reason');
    const receiptId = await transaction(async db => {
        const receipt = await db.query(`SELECT p.id,p.payment_method,p.payment_attempt_id,p.reversed_at,c.tenant_id
            FROM rent_receipts p JOIN rent_charges c ON c.id=p.charge_id
            WHERE p.id=$1 AND c.id=$2`, [req.params.receiptId, req.params.id]);
        check(receipt.rowCount, 'Payment receipt not found.', 404);
        await db.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE', [receipt.rows[0].tenant_id]);
        if (receipt.rows[0].reversed_at) return receipt.rows[0].id as string;
        if (receipt.rows[0].payment_attempt_id) {
            const attempt = await db.query('SELECT status FROM payment_attempts WHERE id=$1 FOR UPDATE', [receipt.rows[0].payment_attempt_id]);
            if (attempt.rows[0]?.status === 'REVERSED') return receipt.rows[0].id as string;
            check(attempt.rows[0]?.status === 'SUCCEEDED', 'Only a completed PayChangu payment can be reversed.', 409);
            const reversed = await db.query(`UPDATE rent_receipts SET reversed_at=now(),reversed_by=$2,reversal_reason=$3
                WHERE payment_attempt_id=$1 AND reversed_at IS NULL RETURNING id`, [receipt.rows[0].payment_attempt_id, req.user!.id, reason]);
            check(reversed.rowCount, 'This payment has already been reversed.', 409);
            await db.query("UPDATE payment_attempts SET status='REVERSED',failure_reason=$2,updated_at=now() WHERE id=$1 AND status='SUCCEEDED'", [receipt.rows[0].payment_attempt_id, `Manually reversed: ${reason}`]);
        } else {
            const reversed = await db.query(`UPDATE rent_receipts SET reversed_at=now(),reversed_by=$2,reversal_reason=$3
                WHERE id=$1 AND reversed_at IS NULL RETURNING id`, [req.params.receiptId, req.user!.id, reason]);
            check(reversed.rowCount, 'This payment has already been reversed.', 409);
        }
        await reflowTenantRentBalances(db, receipt.rows[0].tenant_id);
        return receipt.rows[0].id as string;
    });
    res.json({ id: receiptId });
}));
router.post('/charges/:id/payments', manage, route(async (req, res) => {
    const amount = number(req.body.amount, 'Payment', 0.01), paymentDate = date(req.body.paymentDate), paymentMethod = method(req.body.paymentMethod);
    check(paymentDate <= today(), 'Payment date cannot be in the future.');
    const payment = await transaction(async (db) => {
        if (!await claimRequest(db, req.body.requestId, req.user!.id, `rent:${req.params.id}`))
            return null;
        const selectedCharge = await db.query(`SELECT c.id,c.month,c.tenant_id,t.first_name,t.last_name FROM rent_charges c
            JOIN tenants t ON t.id=c.tenant_id WHERE c.id=$1`, [req.params.id]);
        check(selectedCharge.rowCount, 'Monthly charge not found.', 404);
        await db.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE', [selectedCharge.rows[0].tenant_id]);
        const charge = await db.query(`SELECT c.id,c.month,c.tenant_id,t.first_name,t.last_name FROM rent_charges c
            JOIN tenants t ON t.id=c.tenant_id WHERE c.id=$1 FOR UPDATE OF c`, [req.params.id]);
        // Keep every receipt, including overpayments; the balance may become a credit.
        const receipt = await db.query('INSERT INTO rent_receipts(charge_id,amount,payment_method,payment_date,recorded_by) VALUES ($1,$2,$3,$4,$5) RETURNING id', [req.params.id, amount, paymentMethod, paymentDate, req.user!.id]);
        await reflowTenantRentBalances(db, selectedCharge.rows[0].tenant_id);
        return { id: receipt.rows[0].id, details: `${charge.rows[0].first_name} ${charge.rows[0].last_name} · rent ${charge.rows[0].month}` };
    });
    if (payment) await notifyOwnerOfPayment({ business: 'HOSTEL', amount, paymentMethod, paymentDate, reference: payment.id, details: payment.details });
    res.json({ ok: true });
}));
router.post('/charges/:id/notes', manage, route(async (req, res) => {
    check(typeof req.body.notes === 'string' && req.body.notes.length <= 2000, 'Notes must be at most 2000 characters.');
    const result = await pool.query('UPDATE rent_charges SET notes=$2 WHERE id=$1 RETURNING id', [req.params.id, req.body.notes]);
    check(result.rowCount, 'Monthly charge not found.', 404);
    res.json({ ok: true });
}));
export default router;
