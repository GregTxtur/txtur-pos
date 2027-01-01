from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_name: str = "Txtur CRM"
    base_url: str = "http://localhost:8000"      # public URL, e.g. https://txturtools.com/crm
    root_path: str = ""                          # e.g. /crm when mounted under a path behind nginx
    secret_key: str = "change-me"
    database_url: str = "postgresql+psycopg://postgres:dev@127.0.0.1:5433/txtur_crm"
    timezone: str = "America/New_York"
    postcards_preview_enabled: bool = False
    postcard_thread_admins: str = ""
    postcard_thread_token: str = ""
    postcard_thread_url: str = ""                # hosted Thread on this server; empty for the local preview
    postcard_thread_origin: str = ""
    postcard_dry_run_enabled: bool = False
    postcard_live_pilot_enabled: bool = False
    postcard_pilot_public_landing: str = ""
    postcard_lob_live_key_file: str = ""
    postcard_intake_mailbox: str = ""
    postcard_intake_folder: str = "Campaign Reports"
    postcard_intake_senders: str = ""
    homeowner_beta_enabled: bool = False
    homeowner_live_intake_enabled: bool = False
    homeowner_zip_map: str = "{}"
    homeowner_staff: str = "{}"
    homeowner_site_url: str = "http://127.0.0.1:60445/"
    homeowner_calendar_test_enabled: bool = False

    # Entra ID
    entra_tenant_id: str = ""
    entra_client_id: str = ""
    entra_client_secret: str = ""
    entra_group_admin: str = "CRM-Admin"
    entra_group_sales: str = "CRM-Sales"
    entra_group_ops: str = "CRM-Ops"
    entra_group_marketing: str = "CRM-Marketing"
    entra_group_bistro_richmond: str = ""
    entra_group_readonly: str = "CRM-ReadOnly"

    # Dev only: sign in as a fake admin without Entra
    dev_auth_bypass: bool = False
    dev_user_email: str = "dev@txtur.com"
    dev_user_name: str = "Dev Admin"

    # Integrations (Release B)
    shopify_shop: str = ""                       # e.g. txtur-living.myshopify.com
    shopify_token: str = ""                      # legacy custom-app token (shpat_…), optional
    shopify_client_id: str = ""                  # Dev Dashboard app: client credentials grant
    shopify_client_secret: str = ""
    paid_order_sandbox_enabled: bool = False
    paid_order_webhook_secret: str = ""
    paid_order_inbox_path: str = ""
    paid_order_spec_catalog: str = ""
    paid_order_registry_path: str = ""
    paid_order_live_ledger_path: str = ""
    airtable_live_orders_token: str = ""
    paid_order_confirmation_enabled: bool = False
    paid_order_confirmation_live_enabled: bool = False
    paid_order_confirmation_origin: str = ""
    paid_order_confirmation_quote_dir: str = ""
    paid_order_confirmation_test_recipient: str = ""
    airtable_token: str = ""
    airtable_base: str = ""
    airtable_table: str = ""
    # Isolated fulfillment sandbox; never accepts the known operational Airtable base.
    airtable_delivery_sandbox_enabled: bool = False
    airtable_delivery_sandbox_base: str = ""
    airtable_delivery_sandbox_table: str = ""
    airtable_delivery_sandbox_token: str = ""
    airtable_delivery_sandbox_mapping: str = "{}"
    airtable_delivery_sandbox_webhook_id: str = ""
    airtable_delivery_sandbox_webhook_secret: str = ""
    chatwoot_webhook_secret: str = ""
    chatwoot_base_url: str = ""                  # e.g. https://chat.txturtools.com
    chatwoot_api_token: str = ""                 # agent/super-admin access token: private notes + labels + Action Panel
    chatwoot_account_id: int = 1
    chat_trade_owner_email: str = ""             # who gets trade/commercial chat follow-ups (blank → assignee/roster)
    website_form_secret: str = ""                # shared token the txtur.com forms send (X-Website-Token)
    reservations_mailbox: str = ""               # mailbox the OpenTable emails land in
    # Optional website alert transport. Keep disabled until a sender is configured.
    richmond_events_notify_to: str = ""
    website_alert_smtp_host: str = ""
    website_alert_smtp_port: int = 587
    website_alert_smtp_user: str = ""
    website_alert_smtp_password: str = ""
    website_alert_from: str = ""
    website_alert_smtp_starttls: bool = True


    # Pitch engine
    pitch_lookahead_days: int = 7

    # Certificate-backed service mailbox, separate from staff sign-in
    crm_mail_tenant_id: str = ""
    crm_mail_client_id: str = ""
    crm_mail_mailbox: str = ""
    crm_mail_cert_thumbprint: str = ""
    crm_mail_private_key_path: str = ""
    purchase_card_secret: str = ""
    purchase_card_audience: str = ""
    purchase_card_global_audience: str = ""
    purchase_card_ledger: str = ""
    purchase_card_originator: str = ""
    purchase_card_endpoint: str = ""
    purchase_browser_endpoint: str = ""
    purchase_document_rehearsal_enabled: bool = False
    purchase_document_test_recipient: str = ""
    purchase_review_emails_enabled: bool = False
    purchase_review_test_recipient: str = ""

    # Email auto-logging (Graph, delegated per user)
    autolog_enabled: bool = True
    autolog_lookback_days: int = 30              # first run per user looks back this far
    autolog_internal_domains: str = "txtur.com"  # comma-separated; mail only among these is never logged
    autolog_skip_folders: str = "Private"        # comma-separated folder names whose mail is never logged

    # File store: Lightsail/S3 bucket for saved attachments + uploads + DB backups
    s3_bucket: str = ""                          # empty → files kept under FILES_LOCAL_DIR (dev only)
    s3_region: str = "us-east-1"
    s3_endpoint: str = ""                        # optional custom endpoint
    s3_prefix: str = "crm"
    aws_access_key_id: str = ""                  # optional; on Lightsail leave blank and grant instance access to the bucket
    aws_secret_access_key: str = ""
    files_local_dir: str = "var/files"
    max_upload_mb: int = 50
    backup_enabled: bool = True


settings = Settings()
