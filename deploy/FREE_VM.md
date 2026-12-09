# Deploy NeuroSnake on a free VM

This guide puts the game online at no cost: an Oracle Cloud **Always Free** Arm VM runs the whole stack (game server, PostgreSQL, Caddy for HTTPS), and **DuckDNS** gives a free host name. Total cost: 0.

```mermaid
flowchart LR
    P["Players' browsers"] -->|"HTTPS + WebSocket :443"| C["Caddy<br/>(free Let's Encrypt certificate)"]
    C -->|"http://game:8000"| G["Game server"]
    G --> D[("PostgreSQL")]
    B["deploy/backup.sh (cron, daily)"] -->|"pg_dump"| D
```

> [!NOTE]
> Free tiers change. In 2026 Oracle's Always Free Arm allowance is 2 OCPUs and 12 GB of RAM, which is enough for this stack. Oracle can reclaim an Always Free VM that stays almost idle (CPU, network and memory all under 20%) for 7 days. Check the current terms in the Oracle console.

## 1. Make the VM

1. Make an Oracle Cloud account (a card is asked for verification; Always Free resources are not charged).
2. **Compute > Instances > Create instance**:
   - Image: **Ubuntu 24.04** (or later).
   - Shape: **Ampere (VM.Standard.A1.Flex)**, 2 OCPUs, 12 GB. If the region has no capacity, try again later or pick another availability domain.
   - Add your SSH public key.
3. Open the ports in the cloud firewall: **Networking > Virtual cloud networks > your VCN > Security lists > Default > Add ingress rules**, source `0.0.0.0/0`:
   - TCP 80 (certificate challenge and redirect to HTTPS)
   - TCP 443 (the game)
   - UDP 443 (HTTP/3, optional)

## 2. Get a free host name

1. Sign in at [duckdns.org](https://www.duckdns.org) and add a sub domain, for example `neurosnake` (gives `neurosnake.duckdns.org`).
2. Set its IP to the VM's **public IP** (shown on the instance page).

## 3. Prepare the server

```bash
ssh ubuntu@<public-ip>

# Oracle's Ubuntu images block incoming traffic in iptables too: allow 80 and 443
sudo iptables -I INPUT 6 -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -p tcp --dport 443 -j ACCEPT
sudo iptables -I INPUT 6 -p udp --dport 443 -j ACCEPT
sudo netfilter-persistent save

# Docker
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu && exit   # sign in again so the group applies
```

## 4. Start the game

```bash
ssh ubuntu@<public-ip>
git clone https://github.com/NyoYoAB/neurosnake.git && cd neurosnake
cp .env.example .env
python3 -c "import secrets; print(secrets.token_urlsafe(32))"   # run twice: NS_SECRET, POSTGRES_PASSWORD
nano .env
```

Set these values in `.env`:

| Variable | Value |
| :--- | :--- |
| `NS_SECRET` | a generated secret |
| `POSTGRES_PASSWORD` | another generated secret |
| `NS_DOMAIN` | `neurosnake.duckdns.org` |
| `NS_ALLOWED_ORIGINS` | `https://neurosnake.duckdns.org` (add `,capacitor://localhost` for the iOS app) |
| `NS_TRUST_PROXY` | `true` |
| `NS_BIND` | `127.0.0.1` (the game port is reachable only through Caddy) |

```bash
docker compose --profile https up -d --build
docker compose --profile https logs -f caddy   # wait for "certificate obtained successfully"
```

Open `https://neurosnake.duckdns.org` and play an online game to check that the WebSocket works.

> [!IMPORTANT]
> Keep `NS_BIND=127.0.0.1` whenever `NS_TRUST_PROXY=true`. If the game port were public, a client could send a fake `X-Forwarded-For` header and get around the per-IP limits.

## 5. Daily backups

```bash
./deploy/backup.sh          # test once: writes backups/neurosnake-<time>.dump
crontab -e
# add this line (daily at 03:15 UTC, keeps 14 days):
15 3 * * * cd /home/ubuntu/neurosnake && ./deploy/backup.sh >> backups/backup.log 2>&1
```

Restore a backup (replaces the tables with the content of the backup):

```bash
docker compose exec -T db pg_restore -U neurosnake -d neurosnake --clean --if-exists < backups/neurosnake-YYYYmmdd-HHMMSS.dump
```

> [!WARNING]
> These backups are on the same VM. If the VM is lost, they are lost too. From time to time, copy them to another machine: `scp ubuntu@<public-ip>:neurosnake/backups/*.dump .`

## 6. Update the game

```bash
cd neurosnake && git pull
docker compose --profile https up -d --build
```

The certificates are kept in the `caddydata` volume. Do not delete it: Let's Encrypt limits how often a new certificate can be issued for the same name.
