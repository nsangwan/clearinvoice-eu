# FreshBooks AppStore submission

Use the [FreshBooks listing guide](https://www.freshbooks.com/api/how-to-create-your-freshbooks-listing) and [public app requirements](https://www.freshbooks.com/api/requirement-for-public-apps-on-the-freshbooks-app-store) for ticket #3164027.

## Configure the OAuth app

1. In the FreshBooks developer portal, select or create ClearInvoice EU. Register the exact redirect URI `https://clearinvoice.pistacks.com/api/integrations/freshbooks/callback`. Select only `user:profile:read` and `user:invoices:read`.
2. Bind `FRESHBOOKS_CLIENT_ID` and `FRESHBOOKS_CLIENT_SECRET` to the production clearinvoice-eu Worker through protected secret input. Leave `FRESHBOOKS_REDIRECT_URI` unset for the same-origin default. Start and finish on the same host so the browser sends the signed state cookie.
3. **Webhook URL** — leave blank. Disconnect only clears browser cookies. There is no uninstall or revoke webhook. Users request invoice reads on demand. Never enter the Polar billing webhook here.
4. Check `/api/integrations/freshbooks/status` for configured true and test the install URL below with a real test business before submitting. Without credentials, JSON authorization, callback, invoice reads and conversion return 503. Browser authorization redirects to the integration notice.

The API label `pending_review` means credentials are missing. Confirm actual review status in the portal.

## Listing draft

| Field | Suggested entry |
| --- | --- |
| Pricing | $19 one-time for 25 invoice exports · https://clearinvoice.pistacks.com/checkout/pack19 |
| Listing name | ClearInvoice EU |
| Short description | Check FreshBooks invoices against EN 16931 and export XRechnung XML or ZUGFeRD / Factur-X PDF for European buyers. |
| About the app | ClearInvoice EU helps suppliers identify missing invoice details before sending an electronic invoice to a customer. |
| How it works with FreshBooks | Read your business profile and selected invoice, check VAT and buyer details, then download a file. Your original invoice stays unchanged. |
| Steps to connect | Click Get App. Sign in to FreshBooks. Approve read-only access. Check the business shown in ClearInvoice EU and select an invoice. |
| Categories | Choose the closest invoicing category in the portal (1–5 categories). |
| App installation URL | https://clearinvoice.pistacks.com/api/integrations/freshbooks/authorize |
| Logo | Upload [icon-400.png](../public/icon-400.png) (400 × 400). |
| Developer name and contact | PiStack, nitin@pistacks.com |
| Support contact | nitin@pistacks.com |
| Integration website | https://clearinvoice.pistacks.com/integrations/freshbooks |
| Support website | https://clearinvoice.pistacks.com/support |
| Privacy policy | https://clearinvoice.pistacks.com/privacy |
| Terms | https://clearinvoice.pistacks.com/terms |

Confirm support hours, policies and ability to respond within two business days. In **AppStore Listing → Create a listing**, save a draft, preview it and complete the checks below before **Submit for Review**.

## Connection and export checks

- Approve access and confirm the return to the integration page. The first active accounting business is preferred. If the business is wrong, disconnect before continuing.
- Select a test invoice, supply missing seller and buyer details and resolve validation errors. Download and open XRechnung XML and a Factur-X PDF. If rate limited, wait for the indicated retry interval before trying again.
- Select Disconnect. Verify `POST /api/integrations/freshbooks/disconnect` clears the encrypted browser session and OAuth state, status shows disconnected and invoice reads require a new connection. This signs out the current browser. Revoke app access separately in FreshBooks for provider-wide removal.
- Start again and deny consent. Verify no session is created. For help, send the step and error to nitin@pistacks.com. Omit invoice data, cookies, callback URLs and credentials.
