# Testing & Verification Evidence

Use this document to record command outputs and screenshots for all four required grading categories (Functionality, Data Persistence, Security, and Failure/Recovery) after deploying to AWS EC2 + RDS.

> **Reminder:** Redact or omit any real passwords, SSH private keys, or AWS secret keys before saving screenshots or logs here.

---

## Test Environment Summary

- **AWS Region:** `ap-southeast-1` (Asia Pacific - Singapore)
- **EC2 Instance Type / OS:** `t3.micro` / Ubuntu 24.04 LTS
- **Public URL:** `http://<EC2-PUBLIC-IP>`
- **RDS Engine / Class:** `MySQL 8.4 / db.t3.micro (Private DB Subnet Group)`
- **Test Date:** `<YYYY-MM-DD>`

---

## 1. Functionality Testing (CRUD, Filters, Roles & Health Check)

### 1.1. Automated API Suite (`scripts/test-api.sh`)
Run from your workstation or EC2 instance against the public endpoint:

```bash
chmod +x scripts/test-api.sh
./scripts/test-api.sh http://<EC2-PUBLIC-IP>
```

**Expected Result:** All 13 checks pass (`GET /health` 200 with `database: connected`, `POST` 201 with Title Case priority normalization, filtered `GET` 200, single `GET` 200, three requester `PUT` RBAC guards 403 for technician assignment/priority/resolution, staff `PUT` auto-assign 200, staff `PUT` resolve with `resolvedAt` 200, `DELETE` guard on resolved ticket 400, requester `PUT` close with `closedAt` 200, and soft-delete `DELETE` setting `CANCELLED` 200).

**Captured Terminal Output:**
```text
[Paste ./scripts/test-api.sh output here]
```

### 1.2. Live Health Endpoint (`GET /health`)
```bash
curl -i http://<EC2-PUBLIC-IP>/health
```

**Captured Output:**
```text
[Paste HTTP 200 JSON response showing "database": "connected"]
```

### 1.3. Web UI Evidence (Screenshots)
Save screenshots in `docs/evidence/` and link them below:

- [ ] **Requester View (Create Ticket + Live Health Indicator):** `![Requester View](evidence/01-requester-view.png)`
- [ ] **IT Support Staff View (Assign Technician + Update Status + Resolution Note):** `![Staff View](evidence/02-staff-view.png)`
- [ ] **Requester Close / Cancel Workflow:** `![Resolved and Cancelled Tickets](evidence/03-ticket-lifecycle.png)`

---

## 2. Data Persistence Testing

Verify that ticket records live in **Amazon RDS for MySQL** and survive full container teardown and recreation.

### 2.1. Automated Command (on EC2)
```bash
chmod +x scripts/test-recovery.sh
./scripts/test-recovery.sh http://localhost
```

*(Or run the persistence steps manually on EC2:)*
```bash
# 1. Create a ticket and note its ticketId
curl -s -X POST http://localhost/api/tickets \
  -H "Content-Type: application/json" \
  -H "x-user-role: requester" \
  -d '{"requesterId":"PERSIST-01","requesterName":"Persistence Test","title":"RDS Persistence Check","description":"Must survive docker compose down and up","category":"Software","priority":"Medium"}'

# 2. Stop and remove all containers on EC2
docker compose down

# 3. Recreate containers from ECR images
docker compose up -d

# 4. Verify the ticket still exists in RDS
curl -s http://localhost/api/tickets/<TICKET_ID>
```

**Captured Terminal Output:**
```text
[Paste docker compose down -> docker compose up -d -> curl GET output showing ticket still exists]
```

- [ ] **Persistence Evidence Screenshot:** `![Persistence Test](evidence/04-persistence-test.png)`

---

## 3. Security Testing

### 3.1. Backend Port `3000` Is Not Publicly Accessible
Run from your **local workstation** (outside AWS):

```bash
curl -v --connect-timeout 5 http://<EC2-PUBLIC-IP>:3000/health
```

**Expected Result:** Connection times out (blocked by `it-ticketing-ec2-sg` and no host port mapping on `backend`).

**Captured Output:**
```text
[Paste curl timeout / connection refused output here]
```

### 3.2. Amazon RDS Port `3306` Is Not Publicly Accessible
Run from your **local workstation** (outside AWS):

```bash
# PowerShell (Windows):
Test-NetConnection -ComputerName <RDS-ENDPOINT> -Port 3306

# Or bash / netcat (Linux/macOS):
nc -zv -w 5 <RDS-ENDPOINT> 3306
```

**Expected Result:** `TcpTestSucceeded : False` / connection timeout (RDS has `Public access = No` and `it-ticketing-rds-sg` allows TCP `3306` strictly from `it-ticketing-ec2-sg`).

**Captured Output:**
```text
[Paste Test-NetConnection / nc timeout output here]
```

### 3.3. Role-Based Access Control (RBAC) Negative Testing
Verify that a `requester` receives `HTTP 403 Forbidden` when attempting IT Support Staff actions (assigning a technician, changing priority, or resolving a ticket):

```bash
# Assign technician as requester -> must return 403 Forbidden
curl -i -X PUT http://<EC2-PUBLIC-IP>/api/tickets/<TICKET-ID> \
  -H "Content-Type: application/json" \
  -H "x-user-role: requester" \
  -d '{"assignedTo":"tech-01"}'

# Escalate priority as requester -> must return 403 Forbidden
curl -i -X PUT http://<EC2-PUBLIC-IP>/api/tickets/<TICKET-ID> \
  -H "Content-Type: application/json" \
  -H "x-user-role: requester" \
  -d '{"priority":"Critical"}'

# Resolve ticket as requester -> must return 403 Forbidden
curl -i -X PUT http://<EC2-PUBLIC-IP>/api/tickets/<TICKET-ID> \
  -H "Content-Type: application/json" \
  -H "x-user-role: requester" \
  -d '{"status":"RESOLVED","resolutionNote":"Unauthorized"}'
```

**Expected Result:** All three requests return `HTTP/1.1 403 Forbidden` (also automated inside `./scripts/test-api.sh`).

**Captured Output:**
```text
[Paste HTTP 403 Forbidden responses here]
```

### 3.4. Secrets & Git History Audit
Run locally inside `Cloud-Computing-Project`:

```bash
git log --all --stat -- '.env' '*.pem' '*.key'
git grep -n -E '(AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|aws_secret_access_key|BEGIN RSA PRIVATE KEY)'
```

**Expected Result:** Empty output (zero `.env`, `.pem`, or AWS keys in repository or Git history).

**Captured Output:**
```text
[Paste clean git log / git grep output here]
```

### 3.5. AWS Console Security Screenshots
- [ ] **EC2 Security Group Inbound Rules (80 public, 22 My IP only):** `![EC2 SG](evidence/05-ec2-security-group.png)`
- [ ] **RDS Security Group Inbound Rules (3306 from EC2 SG only):** `![RDS SG](evidence/06-rds-security-group.png)`
- [ ] **RDS Connectivity & Security (Publicly accessible: No, 2-AZ Subnet Group):** `![RDS Private](evidence/07-rds-private-network.png)`
- [ ] **EC2 Attached IAM Role (`it-ticketing-ec2-ecr-role`):** `![IAM Role](evidence/08-ec2-iam-role.png)`

---

## 4. Failure / Recovery Testing

Verify Docker's `restart: always` policy and Nginx's dynamic DNS resolver recover the API automatically after an unexpected container crash.

### 4.1. Simulated Backend Container Crash (on EC2)
*(Note: `docker kill` / `docker stop` marks a container as manually stopped in Docker Engine, which suppresses restart policies. Sending `SIGKILL` to the container's host PID simulates a real unexpected process crash (exit code 137), triggering Docker's `restart: always` auto-recovery.)*

```bash
# 1. Confirm healthy baseline
docker ps
curl -s http://localhost/health

# 2. Simulate an unexpected backend crash (SIGKILL to container process)
sudo kill -9 "$(docker inspect -f '{{.State.Pid}}' ticketing-backend)"

# 3. Wait ~5 seconds and verify Docker auto-restarted it
sleep 5
docker ps

# 4. Confirm /health returns 200 OK again through Nginx
curl -i http://localhost/health
```

**Expected Result:** `ticketing-backend` automatically restarts (`Up X seconds`), `/health` returns `HTTP/1.1 200 OK` with `"database":"connected"`, and existing tickets remain intact in RDS.

**Captured Terminal Output:**
```text
[Paste docker kill -> docker ps -> curl /health recovery output here]
```

- [ ] **Recovery Evidence Screenshot:** `![Recovery Test](evidence/09-failure-recovery.png)`

### 4.2. Optional: EC2 Instance Reboot Verification
```bash
# After rebooting EC2 from AWS Console and waiting ~60 seconds:
curl -i http://<EC2-PUBLIC-IP>/health
```
*(Requires `sudo systemctl enable docker` on EC2 so Docker restarts containers automatically on boot.)*
