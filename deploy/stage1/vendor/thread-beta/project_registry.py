"""Shared customer, lead, project and activity registry behind the local Sales service.

Legacy SALE IDs remain internal link identifiers. A permanent human-readable
Sales ID is assigned once, when any record enters the pipeline.
"""
import json
import re
import automation_controls
import do_not_contact
import drafting_work
import lead_work
import senior_living
import sales_analytics
import staff_registry
import workflow_settings
import purchasing_settings
import calendar_workspace
from datetime import datetime, timezone
from uuid import uuid4


PROJECT_ACTIONS = {
    "directory", "search", "list", "get", "create", "ensure", "promote", "rename",
    *lead_work.ACTIONS, *senior_living.ACTIONS, *do_not_contact.ACTIONS, *automation_controls.ACTIONS, *sales_analytics.ACTIONS, *staff_registry.ACTIONS, *workflow_settings.ACTIONS, *purchasing_settings.ACTIONS, *calendar_workspace.ACTIONS,
    "updateCustomer", "customerHistory", "assign", "stage", "link", "linkCompare", "activity", "attachOrder", "attachDraft", "archive", "reopen", "draftingAction", "draftingConfirm",
}


def now():
    return datetime.now(timezone.utc).isoformat()


def value(data, key, limit=254):
    raw = data.get(key, "")
    if not isinstance(raw, str) or len(raw) > limit:
        raise ValueError("Invalid " + key)
    return raw.strip()


def actor_key(actor):
    email = value(actor or {}, "email").casefold()
    if not email or "@" not in email:
        raise ValueError("Sign in as an associate before changing a project.")
    return email


def initialize(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS shared_customer (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL,
            phone TEXT NOT NULL, shopify_id TEXT NOT NULL DEFAULT '',
            version INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS shared_customer_revision (
            customer_id TEXT NOT NULL REFERENCES shared_customer(id),
            version INTEGER NOT NULL,
            actor_email TEXT NOT NULL,
            actor_name TEXT NOT NULL,
            app TEXT NOT NULL,
            occurred TEXT NOT NULL,
            changes TEXT NOT NULL,
            PRIMARY KEY(customer_id,version)
        );
        CREATE INDEX IF NOT EXISTS shared_customer_email ON shared_customer(email);
        CREATE INDEX IF NOT EXISTS shared_customer_phone ON shared_customer(phone);
        CREATE INDEX IF NOT EXISTS shared_customer_shopify ON shared_customer(shopify_id);
        CREATE TABLE IF NOT EXISTS sales_customer (
            opportunity TEXT PRIMARY KEY REFERENCES opportunity(id),
            customer_id TEXT NOT NULL REFERENCES shared_customer(id),
            stage TEXT NOT NULL DEFAULT 'Lead',
            created TEXT NOT NULL,
            showroom TEXT NOT NULL DEFAULT '',
            version INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS shared_project (
            number INTEGER PRIMARY KEY AUTOINCREMENT,
            opportunity TEXT NOT NULL UNIQUE REFERENCES opportunity(id),
            created TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sales_reference (
            number INTEGER PRIMARY KEY AUTOINCREMENT,
            opportunity TEXT NOT NULL UNIQUE REFERENCES opportunity(id)
        );
        CREATE TABLE IF NOT EXISTS sales_archive (
            opportunity TEXT PRIMARY KEY REFERENCES opportunity(id),
            disposition TEXT NOT NULL, reason TEXT NOT NULL, archived_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sales_title_revision (
            opportunity TEXT NOT NULL REFERENCES opportunity(id),
            version INTEGER NOT NULL, previous_title TEXT NOT NULL, next_title TEXT NOT NULL,
            PRIMARY KEY(opportunity,version)
        );
        CREATE TABLE IF NOT EXISTS project_associate (
            opportunity TEXT NOT NULL REFERENCES opportunity(id),
            email TEXT NOT NULL, name TEXT NOT NULL,
            PRIMARY KEY (opportunity,email)
        );
        CREATE TABLE IF NOT EXISTS project_activity (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            opportunity TEXT NOT NULL REFERENCES opportunity(id),
            action TEXT NOT NULL, actor_email TEXT NOT NULL, actor_name TEXT NOT NULL,
            app TEXT NOT NULL, record TEXT NOT NULL DEFAULT '', occurred TEXT NOT NULL,
            detail TEXT NOT NULL DEFAULT '', event_key TEXT,
            UNIQUE(opportunity,event_key)
        );
        CREATE TABLE IF NOT EXISTS project_artifact_revision (
            app TEXT NOT NULL, record TEXT NOT NULL, revision TEXT NOT NULL,
            PRIMARY KEY(app,record,revision)
        );
    """)
    workflow_settings.initialize(db)
    purchasing_settings.initialize(db)
    calendar_workspace.initialize(db)
    drafting_work.initialize(db)
    lead_work.initialize(db)
    do_not_contact.initialize(db)
    automation_controls.initialize(db)
    db.execute('CREATE TABLE IF NOT EXISTS spec_payment (order_id TEXT PRIMARY KEY, state TEXT NOT NULL)')
    senior_living.initialize(db)
    staff_registry.initialize(db)
    sales_analytics.initialize(db)
    # Keep every existing opportunity link intact. Rows with saved work already
    # qualify as projects; other previously linked leads remain leads.
    db.execute('BEGIN IMMEDIATE')
    pending = db.execute("""
        SELECT o.* FROM opportunity o LEFT JOIN sales_customer s ON o.id=s.opportunity
        WHERE s.opportunity IS NULL
    """).fetchall()
    for record in pending:
        # An exact email is the only identity evidence available on legacy rows.
        matches = db.execute("SELECT id FROM shared_customer WHERE email=? AND email<>''",
                             (record["email"].casefold(),)).fetchall()
        customer_id = matches[0]["id"] if len(matches) == 1 else make_customer(
            db, record["customer"], record["email"].casefold(), "", "")
        is_project = bool(db.execute("SELECT 1 FROM artifact WHERE opportunity=?",
                                     (record["id"],)).fetchone())
        db.execute("INSERT INTO sales_customer(opportunity,customer_id,stage,created,version) VALUES(?,?,?,?,0)",
                   (record["id"],customer_id,"Drafting" if is_project else "Lead",now()))
        if is_project:
            db.execute("INSERT OR IGNORE INTO shared_project(opportunity,created) VALUES(?,?)",
                       (record["id"],now()))

    # Preserve any earlier published project numbers before numbering existing leads.
    # This is also idempotent when another local service opens this registry.
    db.execute("""INSERT OR IGNORE INTO sales_reference(number,opportunity)
               SELECT number,opportunity FROM shared_project ORDER BY number""")
    for row in db.execute("""SELECT s.opportunity FROM sales_customer s
        LEFT JOIN sales_reference r ON r.opportunity=s.opportunity
        WHERE r.opportunity IS NULL ORDER BY s.created,s.opportunity"""):
        db.execute("INSERT INTO sales_reference(opportunity) VALUES(?)",(row["opportunity"],))


def phone_key(phone):
    digits = re.sub(r"\D", "", phone)
    return digits[1:] if len(digits) == 11 and digits.startswith("1") else digits


def make_customer(db, name, email, phone, shopify_id):
    customer_id = "C-" + uuid4().hex
    db.execute("INSERT INTO shared_customer(id,name,email,phone,shopify_id) VALUES(?,?,?,?,?)",
               (customer_id,name,email,phone,shopify_id))
    return customer_id


def resolve_customer(db, data):
    customer_id = value(data, "customerId")
    name, email, phone = value(data,"customer"), value(data,"email").casefold(), value(data,"phone")
    shopify_id = value(data,"shopifyId")
    if email and not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email):
        raise ValueError("Enter a valid customer email.")
    if customer_id:
        row = db.execute("SELECT * FROM shared_customer WHERE id=?", (customer_id,)).fetchone()
        if not row:
            raise ValueError("Select an existing customer.")
        if email and row["email"] and email != row["email"]:
            raise ValueError("The selected customer has a different email. Update the shared profile explicitly.")
        if shopify_id and row["shopify_id"] and shopify_id != row["shopify_id"]:
            raise ValueError("The selected customer belongs to a different Shopify profile.")
        return customer_id
    matches = set()
    for field, key in (("email",email),("shopify_id",shopify_id)):
        if key:
            matches.update(r["id"] for r in db.execute(
                f"SELECT id FROM shared_customer WHERE {field}=?", (key,)))
    if len(phone_key(phone)) >= 7:
        matches.update(r["id"] for r in db.execute("SELECT id,phone FROM shared_customer WHERE phone<>''")
                       if phone_key(r["phone"]) == phone_key(phone))
    if len(matches) > 1:
        raise ValueError("More than one customer matches this information. Select the correct profile.")
    if matches:
        candidate = db.execute("SELECT * FROM shared_customer WHERE id=?", (next(iter(matches)),)).fetchone()
        if ((email and candidate["email"] and email != candidate["email"]) or
            (shopify_id and candidate["shopify_id"] and shopify_id != candidate["shopify_id"])):
            raise ValueError("Customer details conflict with an existing profile. Review before linking.")
        return candidate["id"]
    if not email and len(phone_key(phone)) < 7:
        raise ValueError("Enter a customer email or phone number.")
    return make_customer(db, name, email, phone, shopify_id)


def profile(db, customer_id):
    row = db.execute("SELECT * FROM shared_customer WHERE id=?", (customer_id,)).fetchone()
    return dict(row) if row else None


def project_row(db, opportunity):
    row = db.execute("""
        SELECT o.id,o.title,c.name AS customer,c.email,c.phone,c.shopify_id AS shopifyId,
            c.id AS customerId,c.version AS customerVersion,s.stage,s.created,
            s.showroom AS store,s.version,r.number,p.opportunity AS promoted,
            a.disposition AS archivedStatus,a.reason AS archiveReason,a.archived_at AS archivedAt
        FROM opportunity o JOIN sales_customer s ON s.opportunity=o.id
        JOIN shared_customer c ON c.id=s.customer_id
        JOIN sales_reference r ON r.opportunity=o.id
        LEFT JOIN shared_project p ON p.opportunity=o.id
        LEFT JOIN sales_archive a ON a.opportunity=o.id WHERE o.id=?
    """,(opportunity,)).fetchone()
    if not row:
        raise ValueError("This Sales opportunity is unavailable.")
    record = dict(row)
    number = record.pop("number")
    record["salesId"] = f"{number:06d}"
    record["projectId"] = record["salesId"] if record.pop("promoted") else None
    if record["stage"] == "Closed" and not record["archivedStatus"]:
        record["archivedStatus"] = "Closed"
    record["titleAliases"] = [row["previous_title"] for row in db.execute(
        "SELECT previous_title FROM sales_title_revision WHERE opportunity=? ORDER BY version DESC",
        (opportunity,))]
    # Existing review records may have written rename history before this table existed.
    record["titleAliases"] += [row["detail"].split(" → ",1)[0] for row in db.execute(
        "SELECT detail FROM project_activity WHERE opportunity=? AND action='Project renamed'",
        (opportunity,)) if " → " in row["detail"]]
    record["titleAliases"] = list(dict.fromkeys(record["titleAliases"]))
    record["associates"] = [dict(r) for r in db.execute(
        "SELECT email,name FROM project_associate WHERE opportunity=? ORDER BY name,email",(opportunity,))]
    record['primaryOwner']=drafting_work.primary(db,record)
    record['leadIntake']=lead_work.info(db,opportunity)
    if record['projectId']:
        record['drafting']=drafting_work.projection(db,record)
    return record


def event(db, opportunity, actor, app, action, record="", detail="", key=None):
    email = actor_key(actor)
    name = value(actor,"name") or email
    if app not in {"Thread","Spec","Area","Shopify"}:
        raise ValueError("Unknown application.")
    db.execute("""INSERT OR IGNORE INTO project_activity
        (opportunity,action,actor_email,actor_name,app,record,occurred,detail,event_key)
        VALUES(?,?,?,?,?,?,?,?,?)""",
        (opportunity,action,email,name,app,record,now(),detail,key))


def get(db, opportunity):
    record = project_row(db,opportunity)
    if record.get("leadIntake"): record["leadIntake"] = lead_work.info(db,opportunity,True)
    return {"opportunity":record,
            "artifacts":[dict(row) for row in db.execute(
                "SELECT app,record,title FROM artifact WHERE opportunity=? ORDER BY app,title",(opportunity,))],
            "activity":[dict(row) for row in db.execute(
                """SELECT action,actor_name AS associate,app,record,occurred,detail
                FROM project_activity WHERE opportunity=? ORDER BY id DESC""",(opportunity,))]}


def record_title_change(db, record, title, actor, app):
    if not title or title == record["title"]:
        return
    db.execute("INSERT INTO sales_title_revision VALUES(?,?,?,?)",
               (record["id"], record["version"]+1, record["title"], title))
    db.execute("UPDATE opportunity SET title=? WHERE id=?",(title,record["id"]))
    event(db,record["id"],actor,app,"Project renamed" if record["projectId"] else "Lead renamed",
          detail=f'{record["title"]} → {title}')


def promote(db, opportunity, actor, app, title=None):
    record = project_row(db,opportunity)
    if record["archivedStatus"]:
        raise ValueError("Reopen this archived record in Thread before continuing it.")
    if record["projectId"]:
        return get(db,opportunity)
    record_title_change(db,record,title,actor,app)
    db.execute("INSERT INTO shared_project(opportunity,created) VALUES(?,?)",(opportunity,now()))
    db.execute("UPDATE sales_customer SET stage='Drafting',version=version+1 WHERE opportunity=?",(opportunity,))
    if not record.get('primaryOwner') and not record['associates']:
        drafting_work.set_primary(db,opportunity,actor)
    elif record.get('primaryOwner'):
        drafting_work.set_primary(db,opportunity,record['primaryOwner'])
    db.execute('INSERT OR IGNORE INTO project_associate VALUES(?,?,?)',
               (opportunity,actor_key(actor),value(actor,'name') or actor_key(actor)))
    event(db,opportunity,actor,app,"Project created",detail=title or record["title"],key="project-created")
    return get(db,opportunity)


def linked_orders(db, orders, identity=None):
    """Spec's checkout is the only thing that links a Shopify order, so these are all Spec sales."""
    result = {}
    for link in db.execute("SELECT opportunity,record FROM artifact WHERE app='Shopify'"):
        if identity in (None, link['opportunity']):
            result.setdefault(link['opportunity'], []).append(orders.get(link['record']))
    return result


def paid_in_full(linked):
    # Missing, test, or outstanding orders cannot establish completion.
    if any(order is None or order.get('test') is not False for order in linked):
        return []
    payable = [order for order in linked if not order.get('cancelledAt')]
    return payable if all(order.get('displayFinancialStatus')=='PAID' for order in payable) else []


def new_payment(db, order, started):
    """True when this order was paid after this feature began. Earlier Shopify payments stay historical."""
    row = db.execute('SELECT state FROM spec_payment WHERE order_id=?',(order['id'],)).fetchone()
    state = row['state'] if row else ''
    if state not in {'New','Historical'}:
        if order.get('displayFinancialStatus')!='PAID':
            state = 'Open'
        elif state=='Open' or drafting_work.instant(order.get('processedAt') or started)>drafting_work.instant(started):
            state = 'New'
        else:
            state = 'Historical'
        db.execute('INSERT INTO spec_payment VALUES(?,?) ON CONFLICT(order_id) DO UPDATE SET state=excluded.state',(order['id'],state))
    return state=='New'


def reconcile_paid_projects(db):
    """Resolve invoices, and close the sale if that is switched on, from new verified Spec payments only."""
    snapshot, error = sales_analytics.snapshot()
    if error:
        return
    db.execute("INSERT OR IGNORE INTO spec_payment VALUES('started',?)",(now(),))
    started = db.execute("SELECT state FROM spec_payment WHERE order_id='started'").fetchone()['state']
    closing = automation_controls.enabled(db,'paidSaleClosing')
    actor = {'email':'shopify@txtur.invalid','name':'Shopify'}
    for identity, linked in linked_orders(db,{order.get('id'): order for order in snapshot['orders']}).items():
        fresh = {order['id'] for order in linked if order and order.get('test') is False
                 and not order.get('cancelledAt') and new_payment(db,order,started)}
        payable = paid_in_full(linked)
        if not fresh or not payable:
            continue
        current = project_row(db,identity)
        if not current['projectId'] or current['archivedStatus']:
            continue
        received = [drafting_work.signal(db,current,actor,'paymentReceived',order['id']) for order in payable if order['id'] in fresh]
        if not any(received):
            continue
        reason = 'Shopify verified payment for '+', '.join(order.get('name') or order['id'] for order in payable)
        if closing:
            db.execute('INSERT INTO sales_archive VALUES(?,?,?,?)',(identity,'Converted',reason,now()))
        db.execute('UPDATE sales_customer SET version=version+1 WHERE opportunity=?',(identity,))
        event(db,identity,actor,'Shopify','Payment verified; sale completed' if closing else 'Payment verified',detail=reason)


def dispatch(db, data, actor, app):
    action = data.get("action")
    if action in senior_living.ACTIONS:
        return senior_living.dispatch(db,data,actor,app)
    if action in do_not_contact.ACTIONS:
        return do_not_contact.dispatch(db,data,actor,app)
    if action in automation_controls.ACTIONS:
        return automation_controls.dispatch(db,data,actor,app)
    if action in calendar_workspace.ACTIONS:
        return calendar_workspace.dispatch(db,data,actor,app)
    if action in purchasing_settings.ACTIONS:
        lead_work.require_admin(actor, app, db)
        if action=='purchasingSettingsSave':purchasing_settings.save(db,data.get('settings'),actor)
        settings=purchasing_settings.get(db)
        if action in ('purchasingMailCheck','purchasingMailTest'):
            return {'mailboxTest':purchasing_settings.mailbox_test(settings,actor,send=action=='purchasingMailTest')}
        return {'settings':settings,'liveEnabled':False,'requests':purchasing_settings.pending_requests(),
                'reviewNotifications':purchasing_settings.review_notifications(), **purchasing_settings.purchase_followups()}
    if action in workflow_settings.ACTIONS:
        lead_work.require_admin(actor, app, db)
        if action=='workflowSettingsSave':workflow_settings.save(db,data.get('settings'),actor)
        return {'settings':workflow_settings.get(db)}
    if action in staff_registry.ACTIONS:
        if app!='Thread' or not staff_registry.enabled() or not staff_registry.microsoft_admin(db,actor):
            raise ValueError('Central staff management requires a verified Microsoft administrator in Thread.')
        if action=='staffSave':staff_registry.save_profile(db,data,actor)
        if action=='staffDelete':staff_registry.delete_profile(db,staff_registry.text(data,'id',100),actor)
        return {'staff':[person for person in lead_work.staff_with_ranks(db,include_inactive=True) if not person.get('deleted')]}
    if staff_registry.enabled() and action=='assign' and not staff_registry.microsoft_admin(db,actor):
        raise ValueError('Only a verified Microsoft administrator can change associate assignments.')
    if action in lead_work.ACTIONS: return lead_work.dispatch(db,data,actor,app)
    if action in sales_analytics.ACTIONS: return sales_analytics.dispatch(db,data,actor,app)
    identity = value(data,"id")
    if re.fullmatch(r"[0-9]{6,15}",identity):
        found=db.execute("SELECT opportunity FROM sales_reference WHERE number=?",(int(identity),)).fetchone()
        if not found: raise ValueError("This Sales ID is unavailable.")
        identity=found["opportunity"]
    if identity and not lead_work.visible(db,identity,actor,app):
        raise ValueError("This Sales opportunity is unavailable.")
    if action == "customerHistory":
        actor_key(actor)
        customer_id = value(data, "customerId")
        if not profile(db, customer_id):
            raise ValueError("Select an existing customer.")
        before = data.get("beforeVersion")
        if before is not None and (type(before) is not int or before < 1):
            raise ValueError("Invalid history page.")
        rows = db.execute("""
            SELECT version, actor_name AS associate, actor_email AS associateEmail, app, occurred, changes
            FROM shared_customer_revision
            WHERE customer_id=? AND (? IS NULL OR version < ?)
            ORDER BY version DESC LIMIT 51
        """, (customer_id, before, before)).fetchall()
        revisions = [{**dict(row), "changes": json.loads(row["changes"])} for row in rows[:50]]
        return {"revisions": revisions,
                "nextBeforeVersion": revisions[-1]["version"] if len(rows) > 50 else None}
    if action in {"directory","search","list","get"}:
        actor_key(actor)
        if action == "get":
            return get(db,identity)
        if action == "directory":
            reconcile_paid_projects(db)
            return {"opportunities":[project_row(db,row["opportunity"]) for row in db.execute(
                "SELECT opportunity FROM sales_customer WHERE opportunity NOT IN (SELECT opportunity FROM lead_intake WHERE state<>'Assigned') ORDER BY created DESC")]}
        term = value(data,"query").casefold() or value(data,"email").casefold()
        requested = value(data,"customerId")
        if action == "list":
            found = db.execute("SELECT id FROM shared_customer WHERE id=? OR (email=? AND email<>'')",
                               (requested,term)).fetchall()
        else:
            if len(term) < 2:
                return {"customers":[]}
            number_term = term.lstrip("#")
            number = int(number_term) if number_term.isdigit() and len(number_term) <= 15 else -1
            found = db.execute("""SELECT c.id FROM shared_customer c WHERE
                instr(lower(c.name),?) OR instr(lower(c.email),?) OR instr(c.phone,?) OR
                EXISTS(SELECT 1 FROM sales_customer s JOIN opportunity o ON o.id=s.opportunity
                    JOIN sales_reference r ON r.opportunity=s.opportunity
                    WHERE s.customer_id=c.id AND (r.number=? OR instr(lower(o.title),?) OR
                        EXISTS(SELECT 1 FROM sales_title_revision h WHERE h.opportunity=o.id AND instr(lower(h.previous_title),?)) OR
                        EXISTS(SELECT 1 FROM project_activity a WHERE a.opportunity=o.id AND a.action IN
                            ('Project renamed','Lead renamed') AND instr(lower(a.detail),?))))
                ORDER BY c.name LIMIT 25""",
                (term,term,term,number,term,term,term)).fetchall()
        customers = []
        for row in found:
            item = profile(db,row["id"])
            records=[project_row(db,r["opportunity"]) for r in db.execute(
                """SELECT s.opportunity FROM sales_customer s JOIN sales_reference r
                   ON r.opportunity=s.opportunity WHERE s.customer_id=? ORDER BY r.number DESC""",(item["id"],)) if lead_work.visible(db,r["opportunity"],actor,app)]
            if not records: continue
            item["projects"]=[record for record in records if record["projectId"] and not record["archivedStatus"]]
            item["leads"]=[record for record in records if not record["projectId"] and not record["archivedStatus"]]
            item["archived"]=[record for record in records if record["archivedStatus"]]
            customers.append(item)
        if action == "search":
            return {"customers":customers}
        return {"opportunities":[p for c in customers for p in c["projects"]],"customers":customers}
    actor_key(actor)
    if action in {"create","ensure"}:
        identity = identity or ("SALE-"+uuid4().hex if action=="create" else "")
        if not re.fullmatch(r"SALE-[a-zA-Z0-9_-]{1,90}",identity):
            raise ValueError("A valid sales opportunity ID is required.")
        title = value(data,"title",200)
        if not title:
            raise ValueError("Enter a title.")
        existing = db.execute("SELECT customer_id FROM sales_customer WHERE opportunity=?",(identity,)).fetchone()
        if existing:
            previous = profile(db,existing["customer_id"])
            if (data.get("customerId") and data["customerId"]!=previous["id"] or
                data.get("email") and previous["email"] and data["email"].casefold()!=previous["email"]):
                raise ValueError("This opportunity belongs to another customer.")
            if data.get("kind")=="project" and action=="ensure":
                return promote(db,identity,actor,app)
            return get(db,identity)
        customer_id = resolve_customer(db,data)
        customer = profile(db,customer_id)
        db.execute("INSERT INTO opportunity(id,title,email,customer) VALUES(?,?,?,?)",
                   (identity,title,customer["email"],customer["name"]))
        showroom = (value(data,'store') or value(actor,'showroom')).title()
        if showroom not in {'Richmond','Roanoke'}:
            showroom=''
        direct_project=data.get("kind")=="project"
        db.execute("INSERT INTO sales_customer(opportunity,customer_id,stage,created,showroom) VALUES(?,?,?,?,?)",
                   (identity,customer_id,"Drafting" if direct_project else "Lead",now(),showroom))
        db.execute("INSERT INTO sales_reference(opportunity) VALUES(?)",(identity,))
        staff=staff_registry.lookup(db,actor_key(actor)) if staff_registry.enabled() else None
        if data.get('source') not in {'introduction','homeowner'}:
            if staff and staff['role'] in {'Ambassador','General Staff'}:
                lead_work.route_ambassador_project(db,identity,staff,actor)
            else:
                drafting_work.set_primary(db,identity,actor)
            db.execute("INSERT INTO project_associate VALUES(?,?,?)",
                       (identity,actor_key(actor),value(actor,"name") or actor_key(actor)))
        if direct_project:
            db.execute("INSERT INTO shared_project(opportunity,created) VALUES(?,?)",(identity,now()))
            event(db,identity,actor,app,"Project created",detail=title,key="project-created")
        else:
            event(db,identity,actor,app,{"introduction":"Customer introduction","homeowner":"Homeowner lead registered","reconnect":"Reconnect lead created"}.get(data.get("source"),"Lead created"),
                  key="lead-created")
        return get(db,identity)
    current = project_row(db,identity)
    if action in {'draftingAction','draftingConfirm'}:
        if app!='Thread' or not current['projectId'] or current['archivedStatus']:
            raise ValueError('Select an active project in Thread.')
        if action=='draftingAction':
            snapshot,error=sales_analytics.snapshot()
            linked=[] if error else linked_orders(db,{order.get('id'):order for order in snapshot['orders']},identity).get(identity,[])
            drafting_work.mutate(db,current,actor,data,paid=bool(paid_in_full(linked)))
        else:
            if data.get('version')!=current['drafting']['version']:
                raise ValueError('Project commitments changed. Reopen it before editing.')
            kind=value(data,'kind',80);source=value(data,'record',200);revision=value(data,'revision',100)
            if kind not in {'layoutShared','reviewShared','invoiceSent','samplesRequested','awaitInput','invoiceDrafted'}:
                raise ValueError('Choose a supported confirmation.')
            if kind in {'layoutShared','reviewShared'}:
                target='Area' if kind=='layoutShared' else 'Spec Compare'
                if not db.execute('SELECT 1 FROM artifact WHERE app=? AND record=? AND opportunity=?',(target,source,identity)).fetchone():
                    raise ValueError('Choose a saved document associated with this Sales ID.')
                if target=='Area' and not db.execute('SELECT 1 FROM project_artifact_revision WHERE app=? AND record=? AND revision=?',(target,source,revision)).fetchone():
                    raise ValueError('Choose an existing layout revision.')
                if target=='Spec Compare' and revision!='1':raise ValueError('Choose the saved comparison revision.')
            elif kind in {'invoiceSent','invoiceDrafted'} and not source:
                raise ValueError('Enter the payable invoice reference.')
            if not source:raise ValueError('Enter a reference to the confirmed event.')
            drafting_work.signal(db,current,actor,kind,source,revision=revision)
        return get(db,identity)
    if action == "promote":
        if not current["projectId"] and data.get("title") and data.get("version") is not None and data["version"]!=current["version"]:
            raise ValueError("The lead title changed. Reload before developing the project.")
        if data.get("customerId") and data["customerId"]!=current["customerId"]:
            raise ValueError("The selected lead belongs to a different customer.")
        return promote(db,identity,actor,app,value(data,"title",200))
    if action in {"archive","reopen"}:
        if data.get("version")!=current["version"]:
            raise ValueError("This sales record changed. Reload it before editing.")
        if action=="archive":
            disposition=value(data,"disposition")
            reason=value(data,"reason",500)
            if disposition not in {"Lost","Cold","Converted","Closed"} or not reason:
                raise ValueError("Choose an archive status and enter a reason.")
            if current["archivedStatus"]==disposition:
                return get(db,identity)
            db.execute("""INSERT INTO sales_archive VALUES(?,?,?,?) ON CONFLICT(opportunity)
                DO UPDATE SET disposition=excluded.disposition,reason=excluded.reason,archived_at=excluded.archived_at""",
                (identity,disposition,reason,now()))
            event(db,identity,actor,app,"Sales record archived",detail=f"{disposition} · {reason}")
        else:
            if not current["archivedStatus"]:return get(db,identity)
            db.execute("DELETE FROM sales_archive WHERE opportunity=?",(identity,))
            if current["stage"]=="Closed":
                db.execute("UPDATE sales_customer SET stage='Drafting' WHERE opportunity=?",(identity,))
            event(db,identity,actor,app,"Sales record reopened")
        db.execute("UPDATE sales_customer SET version=version+1 WHERE opportunity=?",(identity,))
        return get(db,identity)
    if action in {"rename","stage","assign"}:
        if data.get("version") != current["version"]:
            raise ValueError("This project changed. Reload it before editing.")
        if action=="rename":
            title=value(data,"title",200)
            if not title: raise ValueError("Enter a project title.")
            if current["title"] == title: return get(db,identity)
            record_title_change(db,current,title,actor,app)
        elif action=="stage":
            stage=value(data,"stage")
            if not current["projectId"] or stage not in {"Drafting","Quoted","Closed"}:
                raise ValueError("Choose a valid project stage.")
            if current["stage"] == stage: return get(db,identity)
            if stage=='Quoted':raise ValueError('Confirm that a payable invoice was sent to move to Invoiced.')
            db.execute("UPDATE sales_customer SET stage=? WHERE opportunity=?",(stage,identity))
            event(db,identity,actor,app,"Stage changed",detail=f'{current["stage"]} → {stage}')
        else:
            associates=data.get("associates")
            if not isinstance(associates,list) or len(associates)>20: raise ValueError("Invalid associate assignments.")
            new={actor_key(item):value(item,"name") for item in associates}
            old={item["email"]:item["name"] for item in current["associates"]}
            if old == new: return get(db,identity)
            owner=current.get('primaryOwner')
            if owner and owner['email'] not in new:raise ValueError('The primary owner stays assigned. Explicit owner reassignment is a separate action.')
            if owner:drafting_work.set_primary(db,identity,owner)
            db.execute("DELETE FROM project_associate WHERE opportunity=?",(identity,))
            db.executemany("INSERT INTO project_associate VALUES(?,?,?)",
                           [(identity,email,name or email) for email,name in new.items()])
            event(db,identity,actor,app,"Associate assignments changed",detail=", ".join(new.values()))
        db.execute("UPDATE sales_customer SET version=version+1 WHERE opportunity=?",(identity,))
        return get(db,identity)
    if action=="updateCustomer":
        customer = profile(db,current["customerId"])
        if data.get("version")!=customer["version"]: raise ValueError("Customer details changed. Reload before editing.")
        name,email,phone=value(data,"customer"),value(data,"email").casefold(),value(data,"phone")
        if not name or (not email and len(phone_key(phone))<7) or (email and not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+",email)):
            raise ValueError("Enter a name and valid contact information.")
        if email and db.execute("SELECT 1 FROM shared_customer WHERE email=? AND id<>?",(email,customer["id"])).fetchone():
            raise ValueError("This email belongs to another customer. Review the profiles.")
        if phone_key(phone) and any(phone_key(r["phone"])==phone_key(phone) for r in db.execute(
            "SELECT phone FROM shared_customer WHERE id<>? AND phone<>''",(customer["id"],))):
            raise ValueError("This phone belongs to another customer. Review the profiles.")
        changed=[field for field,new in [("name",name),("email",email),("phone",phone)] if customer[field]!=new]
        if changed:
            new_values = {"name": name, "email": email, "phone": phone}
            changes = [{"field": field, "before": customer[field], "after": new_values[field]}
                       for field in changed]
            db.execute("""INSERT INTO shared_customer_revision
                (customer_id,version,actor_email,actor_name,app,occurred,changes)
                VALUES(?,?,?,?,?,?,?)""",
                (customer["id"], customer["version"]+1, actor_key(actor),
                 value(actor,"name") or actor_key(actor), app, now(), json.dumps(changes)))
            db.execute("UPDATE shared_customer SET name=?,email=?,phone=?,version=version+1 WHERE id=?",
                       (name,email,phone,customer["id"]))
            db.execute("UPDATE opportunity SET customer=?,email=? WHERE id IN (SELECT opportunity FROM sales_customer WHERE customer_id=?)",
                       (name,email,customer["id"]))
            # Record the action under every project whose shared profile was updated,
            # without duplicating private contact values in activity.
            for row in db.execute("SELECT opportunity FROM sales_customer WHERE customer_id=?",(customer["id"],)):
                event(db,row["opportunity"],actor,app,"Customer details updated",detail=", ".join(changed))
        return get(db,identity)
    if action=="attachDraft":
        record,title=value(data,"record"),value(data,"title",200)
        if app!="Thread" or not current["projectId"] or not re.fullmatch(r"gid://shopify/DraftOrder/\d+",record):
            raise ValueError("Review an existing Shopify draft before associating it.")
        existing=db.execute("SELECT opportunity FROM artifact WHERE app='Shopify draft' AND record=?",(record,)).fetchone()
        if existing and existing["opportunity"]!=identity:raise ValueError("This draft is linked to another project.")
        db.execute("INSERT OR IGNORE INTO artifact VALUES(?,?,?,?)",("Shopify draft",record,identity,title))
        event(db,identity,actor,app,"Existing Shopify draft linked",record,title,"draft:"+record)
        return get(db,identity)
    if action == "linkCompare":
        if app != "Spec" or current["archivedStatus"]:
            raise ValueError("Only Spec can save a comparison to an active sales record.")
        record,title=value(data,"record"),value(data,"title",200)
        if not re.fullmatch(r"CP-[a-f0-9-]{36}",record) or not title:
            raise ValueError("A saved comparison and title are required.")
        existing=db.execute("SELECT opportunity FROM artifact WHERE app='Spec Compare' AND record=?",(record,)).fetchone()
        if existing and existing["opportunity"] != identity:
            raise ValueError("This comparison belongs to a different sales record.")
        if not current["projectId"]:
            promote(db,identity,actor,app)
        db.execute("INSERT OR IGNORE INTO artifact VALUES(?,?,?,?)",("Spec Compare",record,identity,title))
        if not existing:
            event(db,identity,actor,app,"Comparison saved",record,value(data,"description",500),"compare:"+record)
            drafting_work.signal(db,project_row(db,identity),actor,'reviewSaved',record,revision='1')
        return get(db,identity)
    if action in {"link","attachOrder"}:
        if not current["projectId"]:
            raise ValueError("Promote this lead to a project before saving connected work.")
        if action=="link" and current["archivedStatus"]:
            raise ValueError("Reopen the archived sales record in Thread before saving new work.")
        target = "Shopify" if action=="attachOrder" else app
        if target not in {"Spec","Area","Shopify"} or target!=app and app!="Spec":
            raise ValueError("This application cannot link that record.")
        record,title,revision=value(data,"record"),value(data,"title",200),value(data,"revision",100) or "1"
        if not record or not title: raise ValueError("A saved record and title are required.")
        existing=db.execute("SELECT opportunity FROM artifact WHERE app=? AND record=?",(target,record)).fetchone()
        if existing and existing["opportunity"]!=identity: raise ValueError("This record belongs to a different project.")
        db.execute("""INSERT INTO artifact(app,record,opportunity,title) VALUES(?,?,?,?)
                    ON CONFLICT(app,record) DO UPDATE SET title=excluded.title""",(target,record,identity,title))
        first = db.execute("INSERT OR IGNORE INTO project_artifact_revision VALUES(?,?,?)",(target,record,revision)).rowcount
        if first:
            description=value(data,"description",500)
            label = "Shopify checkout linked" if target=="Shopify" else (("Quote" if target=="Spec" else "Plan")+(" revised" if existing else " created"))
            event(db,identity,actor,app,label,record,description or f"{title} · revision {revision}",
                  f"{target}:{record}:{revision}")
            if target=='Area':
                # Area's existing save records are evidence of saved work. Avoid inventing a deadline for a completely empty workbook.
                if '0 furniture items' not in description and description.strip()!='Updated':
                    drafting_work.signal(db,current,actor,'layoutSaved',record,revision=revision)
            elif target=='Shopify':
                drafting_work.signal(db,current,actor,'invoiceDrafted',record,revision=revision)
        return get(db,identity)
    if action=="activity":
        # Only the authenticated server callers supply meaningful named actions.
        label=value(data,"label",120)
        if label not in {"Email sent","Call recorded","Consultation recorded","Quote sent","Payment link sent","Drafting details updated","Project note added"}:
            raise ValueError("Unknown project activity.")
        key=value(data,"eventKey",200)
        if not key: raise ValueError("An activity reference is required.")
        reference=value(data,'record');event(db,identity,actor,app,label,reference,value(data,'description',500),key)
        if app=='Spec' and label=='Payment link sent':
            drafting_work.signal(db,current,actor,'invoiceSent',reference or key,revision='1')
        return get(db,identity)
    raise ValueError("Unknown project action.")
