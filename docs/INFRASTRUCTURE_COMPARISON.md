# VPS & Off-Site Backup Provider Comparison

This document compares realistic Linux VPS providers (for a **2 vCPU / 2 GB RAM** single-node Docker deployment) and S3-compatible off-site backup storage providers (**Backblaze B2** vs. **Cloudflare R2**) for your long-term personal knowledge and writing archive.

---

## 1. Linux VPS Provider Comparison (2 vCPU / 2–4 GB RAM Target)

| Criteria | **Hetzner Cloud (CX22 / CPX11)** | **DigitalOcean (Basic Regular / Premium)** | **Vultr / Linode (Akamai) Shared 2 GB** | **Netcup VPS 250 / 500 G11s** |
| :--- | :--- | :--- | :--- | :--- |
| **Specs at Entry Tier** | **CX22:** 2 vCPU, **4 GB RAM**, 40 GB NVMe, 20 TB traffic | **2 GB / 1–2 vCPU:** 50–60 GB SSD, 2–3 TB traffic | **2 GB / 1 vCPU:** 50–55 GB NVMe, 2 TB traffic | **2–4 vCPU, 2–4 GB RAM**, 64–128 GB SSD |
| **Total Monthly Cost (USD/EUR)** | **~€4.50–€5.50 / mo** (~\$5–\$6/mo including IPv4) | **\$12–\$18 / mo** | **\$10–\$12 / mo** | **~€3.50–€6.00 / mo** (often 6–12 mo contract) |
| **Storage Capacity & Expansion** | 40 GB local NVMe; Block Storage Volumes at **~€0.052/GB/mo** | 50–60 GB SSD; Block Volumes at **\$0.10/GB/mo** | 50–55 GB NVMe; Block Volumes at **\$0.10/GB/mo** | 64–128 GB local SSD included |
| **Reliability & Network** | Very high hardware & network reliability in EU (Nuremberg, Falkenstein, Helsinki) and US (Ashburn, Hillsboro). Strong latency to MENA/Europe from Germany. | High reliability, mature global regions (Frankfurt, London, Amsterdam, NYC), simple UI. | Good global footprint, slightly noisier shared CPU neighbors at the lowest tier. | High reliability in Germany (Nuremberg), slightly older control panel UX, billing contracts. |
| **Backup & Restore Performance** | High-throughput NVMe (>1,000 MB/s sequential) + 20 TB egress makes `restic` off-site push/pull fast (~1–3 min for a 5 GB archive). Optional €0.90/mo automated VM snapshots. | Good SSD I/O; 2–3 TB egress is plenty for personal backups; VM snapshots cost 20% extra. | Similar to DigitalOcean. | Fast local SSD; manual contract cancellation rules. |
| **Data Portability** | 100% standard Ubuntu/Debian Linux VM + Docker + SSH. Zero proprietary services required. | 100% standard Ubuntu/Debian Linux VM + Docker + SSH. | 100% standard Linux VM + Docker + SSH. | 100% standard Linux VM + Docker + SSH. |
| **Long-Term Maintenance** | Hourly billing, instant cancel/resize, rock-solid Ubuntu LTS images, Cloud Firewall included free. | Hourly billing, simple firewall, higher ongoing cost over 5–10 years (\$720–\$1,080 over 5 yrs vs ~\$330 on Hetzner). | Hourly billing, comparable to DO. | Lowest price per GB disk, but less flexible billing terms. |

### VPS Recommendation
1. **Best Overall Value & Performance:** **Hetzner Cloud CX22 (Germany — Nuremberg or Falkenstein)** at **~€4.50–€5.50/month**.
   - Gives you **2 vCPU + 4 GB RAM + 40 GB NVMe** (double the RAM of competitors for less than half the price) and excellent network routing to the Middle East and Europe.
2. **Best Alternative (if you already have an account or prefer a US-based provider with simpler onboarding):** **DigitalOcean Basic Droplet (Frankfurt or Amsterdam, 2 GB RAM)**.
   - Functionally identical once SSH and Docker are running, just ~\$7–12/month more expensive over the long term.

> **Portability Note:** Because our entire application state lives inside `/srv/knowledge-data` (one SQLite file + one media directory) and runs via standard `docker compose`, moving between Hetzner, DigitalOcean, Vultr, or even a home server takes under 30 minutes (`restic restore` + `docker compose up -d`).

---

## 2. Off-Site Backup Storage: Backblaze B2 vs. Cloudflare R2

Both Backblaze B2 and Cloudflare R2 work natively with **`restic`** (via their S3-compatible APIs). With `restic`, backups are **client-side encrypted (AES-256-GCM / Poly1305)** and deduplicated on your VPS *before* leaving the server, so neither provider can ever read your private articles or media.

| Dimension | **Backblaze B2 (Pay-As-You-Go)** | **Cloudflare R2** |
| :--- | :--- | :--- |
| **Free Storage Tier** | **10 GB free** forever | **10 GB / month free** (Standard storage) |
| **Storage Price (Above 10 GB)** | **\$6 / TB / month** (\$0.006 / GB / mo) | **\$15 / TB / month** (\$0.015 / GB / mo — 2.5× B2's storage rate) |
| **Egress (Restore / Download) Bandwidth** | **Free up to 3× your stored volume per month** (e.g., if you store 20 GB, you get 60 GB/mo of free restores); \$0.01/GB beyond that. | **\$0 (100% free egress)** |
| **API Request Pricing (`restic` operations)** | Class A (writes): free. Class B (reads): 2,500 free/day, then \$0.004 / 10,000. Class C (list/meta): 2,500 free/day, then \$0.004 / 1,000. | Class A (writes/lists): **1 million free/month**, then \$4.50 / million. Class B (reads): **10 million free/month**, then \$0.36 / million. |
| **Cost Estimate: 10 GB Archive** | **\$0.00 / month** | **\$0.00 / month** |
| **Cost Estimate: 50 GB Archive** | **~\$0.24 / month** (40 GB billable × \$0.006) | **~\$0.60 / month** (40 GB billable × \$0.015) |
| **Cost Estimate: 200 GB Archive** | **~\$1.14 / month** | **~\$2.85 / month** |
| **`restic` Compatibility & Maturity** | Native `b2:` and `s3:` backends in `restic` for 8+ years; Battle-tested for archival backups, object lock, and lifecycle rules. | Works via `restic` `s3:` backend (`s3:https://<account>.r2.cloudflarestorage.com/<bucket>`). |
| **Operational Differences** | Purpose-built for cold/warm backup repositories; supports fine-grained application keys scoped to a single bucket and prefix; independent from your DNS/CDN provider. | Convenient if you already manage your domain's DNS on Cloudflare (single dashboard and billing account). |

### Off-Site Backup Recommendation
- **Choose Backblaze B2** if you want a **dedicated, independent backup vault** with the lowest long-term storage cost (\$0.006/GB/mo) and a decade-long track record with `restic`. Since B2 includes **free monthly egress up to 3× your stored data**, full disaster-recovery restores and semi-annual restore drills cost **\$0**.
- **Choose Cloudflare R2** if you plan to register or manage your domain DNS on Cloudflare and prefer having **one single account** for both DNS and off-site backups (under 10 GB both are \$0/month; at 50 GB the difference is only ~\$0.36/month).
- **Best Practice for a 10-Year Archive:** Because `restic` uses a single environment file for the repository URL and credentials, you can start with either B2 or R2 on the free 10 GB tier—or even push weekly snapshots to a second bucket on the other provider with a 3-line cron addition.
