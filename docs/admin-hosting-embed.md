# Admin Portal Hosting (embed)

## What it is

Admins open **Hosting** in the Admin Portal left sidebar. The main area loads the existing Organizer Dashboard inside an iframe. Host navigation appears as a **right-side toolkit** toggled by an edge arrow.

Normal host users still use `organizer-dashboard.html` with the left sidebar unchanged.

## Layout

```text
Admin left nav | Host dashboard content | [>] toolkit edge
               |                        | Host tabs when open
```

## Key pieces

| Piece | Location |
|-------|----------|
| Admin nav + iframe panel | `frontend/admin-portal.html` (`data-section="hosting"`, `#adminHostingPanel`) |
| Section wiring | `frontend/js/admin-portal.js` (`VALID_SECTIONS`, `ensureHostingFrame`, `applySection`) |
| Embed styles | `frontend/css/admin-portal.css` (`.admin-hosting*`) |
| Embed flag | `organizer-dashboard.html?adminEmbed=1` → `html.admin-embed` |
| Right toolkit | `frontend/css/organizer-dashboard.css` + toggle in `organizer-dashboard.js` |
| KYC bypass (admin) | `backend/APIs/host_events_api.py` publish gate; FE skips verification UI in embed |

## Auth in the iframe

Same-origin embed shares:

- `localStorage` / `sessionStorage` keys used by `JodAuth` (`jod_access_token`, `jod_user`, …)
- Cookie session via `credentials: "include"` on API calls

No token postMessage bridge is required. If the iframe session is missing, it redirects to login with `admin-portal.html` as the return target.

## Admin host API access

- `is_admin` users skip organizer KYC when `ORGANIZER_VERIFICATION_REQUIRED` is on.
- Manage/publish from the embed stamps `event_management.event_type = "admin_hosting"` for later filtering.
- Events are scoped to the signed-in admin user (`organizer_email` / `host_id` / `customer_id`), same as a normal host workspace. Multi-host impersonation is out of scope for this phase.
- The Action 360 landing studio mounts only for the super admin (`ADMIN_EMAIL`). Invited admins get a blank host dashboard and publish their own event website.
- Landing PUT / publish / image / media require the super admin. Invited admins cannot edit the live Action 360 page.
- Official Action 360 QR check-in belongs to the Action 360 host row or the super admin's Event Day, not an invited admin's separate event.

## How to verify

1. Sign in as admin → Admin Portal.
2. Click **Hosting** → host Overview loads in the main pane.
3. Click the right-edge arrow → host toolkit opens (Overview, Manage, Design, …).
4. Switch tabs; leave Hosting → other admin sections still work.
5. Open `organizer-dashboard.html` as a normal host → left sidebar layout unchanged.
