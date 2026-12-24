"""Seed pipelines, stages, cadences, offers and the first Pitch. Safe to re-run: updates by key, never deletes."""
from __future__ import annotations

from sqlalchemy.orm import Session

from .models import LOB, Offer, Pipeline, Pitch, Stage

PIPELINES = [
    {
        "key": "retail_sale", "name": "Retail Sale", "lob": LOB.b2c, "kind": "sale", "sort_order": 10,
        "stages": [
            {"key": "intake", "name": "Intake", "color": "slate",
             "entry_tasks": [{"title": "Complete customer intake", "body": "Set the guest up with Txtur: contact details, how they found us, what they're furnishing."}],
             "cadence": [{"offset_hours": 24, "title": "24h Welcome Home follow-up",
                          "body": "Personal welcome. Offer a free in-home consult and a reservation at Stock."}]},
            {"key": "design_consult", "name": "Design Consult", "color": "violet",
             "entry_tasks": [{"title": "Schedule in-home or 1-on-1 design consult"}],
             "cadence": [{"offset_hours": 72, "title": "Consult follow-up", "body": "Confirm consult happened; capture selections and next step."}]},
            {"key": "drafting", "name": "Drafting", "color": "sky",
             "entry_tasks": [{"title": "Create draft order in Shopify", "body": "Attach the spec file. Record the draft order number on the deal."}],
             "cadence": [
                 {"offset_hours": 48, "title": "48h draft follow-up"},
                 {"offset_hours": 72, "title": "72h follow-up — include fabric timelines", "body": "Give lead times for the covers they chose; note any supply risk."},
                 {"offset_hours": 168, "title": "Day-7 revisit/refresh + curated incentive",
                  "body": "Invite them back to take a second look with a partner or friend — complimentary refreshments at Stock (subject to Stock hours)."},
                 {"offset_hours": 720, "title": "Day-30: still looking? Disposition or park",
                  "body": "Decide with the guest: move ahead, park with a check-in date, or close."},
             ]},
            {"key": "ordered", "name": "Ordered", "color": "emerald", "is_won": True,
             "entry_tasks": [{"title": "Send big thank-you + order expectations note"}]},
            {"key": "parked", "name": "Parked", "color": "amber", "is_parked": True,
             "cadence": [{"offset_hours": 720, "title": "30-day parked check-in", "body": "Light touch: anything changed? New pieces they'd like to see?"}]},
            {"key": "lost", "name": "Lost", "color": "rose", "is_lost": True},
        ],
    },
    {
        "key": "order_fulfillment", "name": "Order Fulfillment", "lob": LOB.b2c, "kind": "fulfillment", "sort_order": 20,
        "stages": [
            {"key": "cover_ordering", "name": "Cover Ordering", "color": "slate",
             "entry_tasks": [{"title": "Send production & logistics introduction email"}]},
            {"key": "cover_delay", "name": "Cover Delay", "color": "amber",
             "entry_tasks": [{"title": "Contact client: wait on cover or re-select", "body": "Send supply-delay note with calendar link; offer 'sorry for the supply issue' lunch/brunch/app at Stock."}]},
            {"key": "in_production", "name": "In Production", "color": "sky",
             "entry_tasks": [{"title": "Notify client: cover arrived / in production (good news)"}]},
            {"key": "install_scheduled", "name": "Install Scheduled", "color": "violet",
             "entry_tasks": [{"title": "Send install-process email with calendar invite"}],
             "cadence": [{"offset_hours": 0, "title": "Confirm install (3 days out, then day before)"}]},
            {"key": "installed", "name": "Installed", "color": "emerald",
             "entry_tasks": [{"title": "Install-day 'Thank you for making us part of your home' note"},
                             {"title": "Personal thank-you; identify next project; open new deal if so"}],
             "cadence": [
                 {"offset_hours": 48, "title": "48h: How did we do?"},
                 {"offset_hours": 168, "title": "Day-7: review / NPS ask"},
                 {"offset_hours": 336, "title": "Day-14: 'Something else to make your home perfect' offer"},
             ]},
            {"key": "post_install", "name": "Post-Install", "color": "teal"},
            {"key": "closed", "name": "Closed", "color": "slate", "is_won": True},
        ],
    },
    {
        "key": "pitch_reservation", "name": "Reservation → Showroom Cocktails", "lob": LOB.hosp_restaurant,
        "kind": "pitch", "sort_order": 30,
        "stages": [
            {"key": "upcoming", "name": "Upcoming", "color": "slate",
             "entry_tasks": [{"title": "Write a personal invitation", "body": "Invite the party to pre-dinner cocktails in one of the showroom living rooms. Make it nice."}]},
            {"key": "invited", "name": "Invited", "color": "sky",
             "cadence": [{"offset_hours": 24, "title": "Any reply? Confirm arrangements with the host stand."}]},
            {"key": "accepted", "name": "Accepted", "color": "violet",
             "entry_tasks": [{"title": "Tell the restaurant: cocktails in the showroom before this reservation", "body": "Confirm seating area, time, and who greets them."}]},
            {"key": "hosted", "name": "Hosted", "color": "emerald",
             "entry_tasks": [{"title": "Personal thank-you; any furniture interest?", "body": "If yes, hand off to Retail Sale."}]},
            {"key": "follow_up", "name": "Follow-up", "color": "teal",
             "cadence": [{"offset_hours": 168, "title": "One-week check-in"}]},
            {"key": "converted", "name": "Converted", "color": "emerald", "is_won": True},
            {"key": "declined", "name": "Declined / No reply", "color": "rose", "is_lost": True},
        ],
    },
]

OFFERS = [
    {"key": "showroom_cocktails", "name": "Pre-dinner cocktails in the showroom", "lob": LOB.hosp_restaurant,
     "description": "Complimentary cocktails for the party in a showroom living room before their reservation."},
    {"key": "welcome_home_consult", "name": "Welcome Home — free in-home design consult", "lob": LOB.b2c},
    {"key": "second_look", "name": "Second look — complimentary refreshments at Stock", "lob": LOB.b2c,
     "terms": "Subject to Stock's operating hours."},
    {"key": "supply_sorry", "name": "Sorry for the supply issue — lunch / brunch / app on the house", "lob": LOB.b2c},
    {"key": "new_digs", "name": "Celebrate your new digs at Stock", "lob": LOB.b2c,
     "terms": "Reservation made by Design Sales with order reference."},
    {"key": "home_perfect", "name": "Something else to make your home perfect", "lob": LOB.b2c},
]

PITCH_TEMPLATE = """Hi {{ first_name }},

I saw you have a table for {{ party_size }} at {{ location }} on {{ reservation_date }} at {{ reservation_time }} — we're really looking forward to having you.

If it sounds nice, I'd love to have your party come a little early and settle into one of the living rooms in our gallery for a cocktail on us before dinner. No agenda, just a comfortable place to start the evening. If you'd like, I can show you around; if not, we'll simply make sure you're well taken care of.

Would that work for you? Just reply and I'll set it up with the host stand.

{{ sender_first_name }}
Txtur · Stock"""


def seed(db: Session) -> None:
    for p in PIPELINES:
        pipe = db.query(Pipeline).filter(Pipeline.key == p["key"]).first()
        if not pipe:
            pipe = Pipeline(key=p["key"])
            db.add(pipe)
        pipe.name, pipe.lob, pipe.kind, pipe.sort_order = p["name"], p["lob"], p["kind"], p["sort_order"]
        db.flush()
        for i, s in enumerate(p["stages"]):
            st = db.query(Stage).filter(Stage.pipeline_id == pipe.id, Stage.key == s["key"]).first()
            if not st:
                st = Stage(pipeline_id=pipe.id, key=s["key"])
                db.add(st)
            st.name = s["name"]
            st.sort_order = i * 10
            st.color = s.get("color")
            st.is_won, st.is_lost, st.is_parked = s.get("is_won", False), s.get("is_lost", False), s.get("is_parked", False)
            st.entry_tasks = s.get("entry_tasks", [])
            st.cadence = s.get("cadence", [])
    for o in OFFERS:
        off = db.query(Offer).filter(Offer.key == o["key"]).first()
        if not off:
            off = Offer(key=o["key"])
            db.add(off)
        off.name, off.lob = o["name"], o.get("lob")
        off.description, off.terms = o.get("description"), o.get("terms")
    db.flush()
    board = db.query(Pipeline).filter(Pipeline.key == "pitch_reservation").one()
    retail = db.query(Pipeline).filter(Pipeline.key == "retail_sale").one()
    offer = db.query(Offer).filter(Offer.key == "showroom_cocktails").one()
    pitch = db.query(Pitch).filter(Pitch.key == "reservation_cocktails").first()
    if not pitch:
        pitch = Pitch(key="reservation_cocktails", message_template=PITCH_TEMPLATE,
                      message_subject="Cocktails before dinner at Stock?")
        db.add(pitch)
    pitch.name = "Upcoming Reservation → Showroom Cocktails"
    pitch.description = ("Guests with an upcoming reservation are invited to pre-dinner cocktails in a showroom "
                         "living room. Personal outreach from a design sales associate; nothing automated is sent.")
    pitch.lob_from, pitch.lob_to = LOB.hosp_restaurant, LOB.b2c
    pitch.pipeline_id, pitch.handoff_pipeline_id, pitch.offer_id = board.id, retail.id, offer.id
    pitch.trigger = {"touchpoint_kind": "reservation", "lookahead_days": 7, "exclude_status": ["cancelled", "canceled", "no_show"]}
    db.commit()


if __name__ == "__main__":
    from .db import SessionLocal
    with SessionLocal() as s:
        seed(s)
    print("seeded")
