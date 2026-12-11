# Containerized IT Support Ticketing System

A containerized IT support ticketing web application built with React, Nginx, Node.js, Express, and MySQL, deployed on AWS in `ap-southeast-1` (Asia Pacific - Singapore).

Requesters can submit support tickets, track their own requests by ID, close resolved tickets, or cancel open ones. IT support staff can filter the full queue, assign technicians, change priority and status, and add resolution notes. Ticket statuses move through `OPEN -> ASSIGNED -> IN_PROGRESS -> RESOLVED -> CLOSED`, with soft cancellation moving eligible tickets to `CANCELLED`.

---

## Architecture

![As-built AWS cloud architecture](docs/architecture.png)

Incoming HTTP traffic on port 80 reaches an Nginx container on Amazon EC2, which serves the React build and proxies `/api/*` and `/health` over an internal Docker bridge network (`ticketing-net`) to the Express API on port 3000. The backend connects over TLS (`DB_SSL=true`) to an Amazon RDS MySQL 8.4 instance placed in a two-AZ private DB subnet group. Neither port 3000 nor port 3306 is reachable from the public internet.

See [docs/architecture.md](docs/architecture.md) for the request data flow, security group matrix, and track trade-offs.

---

## AWS Services Used

| Service | Deployed Configuration | Purpose |
| :--- | :--- | :--- |
| Amazon VPC | `it-ticketing-vpc` (`10.0.0.0/16`), 1 public subnet (AZ-1), 2 private subnets (AZ-1, AZ-2), 1 IGW, no NAT Gateway | Separates the public EC2 host from the private RDS subnets without NAT Gateway overhead. |
| Amazon EC2 | `it-ticketing-ec2`, `t3.micro`, Ubuntu 24.04 LTS, 20 GiB `gp3` | Runs Docker Engine and Docker Compose for the Nginx frontend and Express backend containers. |
| Amazon ECR | Private repositories `it-ticketing-backend` and `it-ticketing-frontend` (`ap-southeast-1`) | Stores tagged container images (`v1`) pulled by the EC2 host. |
| Amazon RDS | `it-ticketing-db`, MySQL 8.4, `db.t3.micro` / `db.t4g.micro`, Single-AZ, 20 GiB, private only | Persists the `SupportTicket` table inside the `it-ticketing-private-db-subnets` subnet group. |
| AWS IAM | Role `it-ticketing-ec2-ecr-role` (`AmazonEC2ContainerRegistryReadOnly`) | Grants EC2 temporary IMDSv2 credentials to pull from ECR without static keys. |
| Security Groups | `it-ticketing-ec2-sg`, `it-ticketing-rds-sg` | Allows TCP 80 publicly and TCP 22 from the admin IP on EC2; restricts TCP 3306 on RDS strictly to `it-ticketing-ec2-sg`. |

---

## API Endpoints

Optional headers for role-based checks: `x-user-role` (`requester` or `staff`) and `x-requester-id`.

| Method | Endpoint | Behavior |
| :--- | :--- | :--- |
| `POST` | `/api/tickets` | Creates a ticket with a UUID v4 `ticketId` and normalized priority (`Low`, `Medium`, `High`, `Critical`). |
| `GET` | `/api/tickets` | Lists tickets sorted by `createdAt DESC`. Supports query filters: `requesterId`, `status`, `priority`, `assignedTo`, `category`. |
| `GET` | `/api/tickets/:ticketId` | Returns a single ticket by UUID. |
| `PUT` | `/api/tickets/:ticketId` | Updates assignment, priority, status, or `resolutionNote`. Auto-transitions `OPEN -> ASSIGNED` on assignment and sets `resolvedAt` / `closedAt`. Rejects staff-only fields from `requester` with HTTP `403`. |
| `DELETE` | `/api/tickets/:ticketId` | Soft-cancels an eligible ticket by setting `status = 'CANCELLED'`. Returns HTTP `400` if already `RESOLVED`, `CLOSED`, or `CANCELLED`. |
| `GET` | `/health` | Runs `SELECT 1` against MySQL/RDS and returns HTTP `200` (`database: "connected"`) or HTTP `503`. |

### Database Schema (`SupportTicket`)

The table is created automatically on backend startup in [backend/src/db.js](backend/src/db.js).

| Column | Type | Notes |
| :--- | :--- | :--- |
| `ticketId` | `CHAR(36)` | Primary key (UUID v4) |
| `requesterId` | `VARCHAR(100)` | Not null, indexed |
| `requesterName` | `VARCHAR(150)` | Not null |
| `title` | `VARCHAR(200)` | Not null |
| `description` | `TEXT` | Not null |
| `category` | `VARCHAR(50)` | Not null |
| `priority` | `ENUM('Low','Medium','High','Critical')` | Default `'Medium'`, indexed |
| `status` | `ENUM('OPEN','ASSIGNED','IN_PROGRESS','RESOLVED','CLOSED','CANCELLED')` | Default `'OPEN'`, indexed |
| `assignedTo` | `VARCHAR(100)` | Nullable |
| `resolutionNote` | `TEXT` | Nullable |
| `createdAt` | `DATETIME` | Default `CURRENT_TIMESTAMP`, indexed |
| `updatedAt` | `DATETIME` | Auto-updated on row change |
| `resolvedAt` | `DATETIME` | Nullable, set when `status -> RESOLVED` |
| `closedAt` | `DATETIME` | Nullable, set when `status -> CLOSED` |

---

## Repository Layout

```text
Cloud-Computing-Project/
├── backend/                  # Express + mysql2 API and non-root Dockerfile
├── frontend/                 # React + Vite app, Nginx reverse proxy config, multi-stage Dockerfile
├── scripts/
│   ├── push-ecr.sh           # Builds linux/amd64 images and pushes to ECR
│   ├── test-api.sh           # Runs 13 CRUD, filter, RBAC (403), and /health checks
│   └── test-recovery.sh      # Verifies persistence (down/up) and crash recovery (SIGKILL)
├── docs/
│   ├── architecture.md       # Architecture details, data flow, and trade-offs
│   ├── architecture.png      # As-built architecture diagram
│   ├── dataflow.png          # Request and data flow diagram
│   └── testing-evidence.md   # Captured test outputs and screenshots
├── docker-compose.yml        # EC2 deployment stack (port 80, internal backend, restart: always)
├── docker-compose.local.yml  # Local MySQL 8.4 override for development
├── .env.example              # Environment variable template (no credentials)
├── .gitattributes            # Keeps LF line endings on shell scripts
└── .gitignore                # Ignores .env, *.pem, *.key, node_modules, dist
```

---

## Local Setup

Copy `.env.example` to `.env`, set `DB_USER`, `DB_PASSWORD`, `DB_NAME=ticketing_db`, `MYSQL_ROOT_PASSWORD`, and `FRONTEND_PORT=8080`, then start the stack with the local MySQL 8.4 override:

```bash
cp .env.example .env
docker compose -f docker-compose.yml -f docker-compose.local.yml up --build -d
```

The UI is available at `http://localhost:8080`. To run the automated checks locally:

```bash
./scripts/test-api.sh http://localhost:8080
./scripts/test-recovery.sh http://localhost:8080 "-f docker-compose.yml -f docker-compose.local.yml"
```

---

## AWS Deployment (`ap-southeast-1`)

All resources below are provisioned in `ap-southeast-1` (Asia Pacific - Singapore). Before creating billable resources, configure an AWS Budget alert in Billing and Cost Management.

### 1. VPC and Subnets
In **VPC -> Create VPC**, choose **VPC and more** with name prefix `it-ticketing`, CIDR `10.0.0.0/16`, `2` Availability Zones, `1` public subnet, `2` private subnets, `None` for NAT gateways, `None` for VPC endpoints, and DNS hostnames/resolution enabled.

### 2. Security Groups
Create two security groups inside `it-ticketing-vpc`:

- `it-ticketing-ec2-sg`: inbound TCP `80` from `0.0.0.0/0` and TCP `22` from `My IP` (update this source IP if the local ISP IP rotates; never open port 22 to `0.0.0.0/0`).
- `it-ticketing-rds-sg`: inbound TCP `3306` (`MYSQL/Aurora`) with source set to the Security Group ID of `it-ticketing-ec2-sg`.

### 3. IAM Role
In **IAM -> Roles**, create an EC2 service role named `it-ticketing-ec2-ecr-role`. Attach `AmazonEC2ContainerRegistryPowerUser` temporarily if building and pushing images from EC2 in step 7, then replace it with `AmazonEC2ContainerRegistryReadOnly` for runtime operation.

### 4. Private ECR Repositories
In **Amazon ECR -> Private registry -> Repositories**, create two private repositories: `it-ticketing-backend` and `it-ticketing-frontend`.

### 5. RDS Subnet Group and MySQL 8.4 Instance
1. In **RDS -> Subnet groups**, create `it-ticketing-private-db-subnets` in `it-ticketing-vpc` using both private subnets across AZ-1 and AZ-2.
2. In **RDS -> Databases -> Create database**, configure:
   - Creation method: `Standard create`, Engine: `MySQL 8.4.x` (MySQL 8.0 reached end of standard support on July 31, 2026 and incurs Extended Support surcharges).
   - Template: `Sandbox` (Single-AZ deployment).
   - Identifier: `it-ticketing-db`, master user `admin`, credentials management `Self managed`.
   - Instance class: `db.t3.micro` or `db.t4g.micro`; storage `20 GiB` `gp3`/`gp2` with storage autoscaling disabled.
   - Connectivity: `Don't connect to an EC2 compute resource`, VPC `it-ticketing-vpc`, subnet group `it-ticketing-private-db-subnets`, `Public access: No`, existing security group `it-ticketing-rds-sg` (remove `default`).
   - Monitoring: `Standard` Database Insights, Enhanced Monitoring disabled.
   - Additional configuration: initial database name `ticketing_db`, automated backups disabled (`0` days), deletion protection disabled.
3. Wait for status `Available` and note the RDS endpoint.

### 6. EC2 Instance and Host Setup
Launch an Ubuntu Server 24.04 LTS (`t3.micro`, 20 GiB `gp3`) instance named `it-ticketing-ec2` in the public subnet of `it-ticketing-vpc` with public IP enabled, security group `it-ticketing-ec2-sg`, IAM instance profile `it-ticketing-ec2-ecr-role`, and an SSH key pair (`it-ticketing-key.pem` stored outside the repo).

Connect over SSH, add a 2 GiB swap file (so frontend builds do not run out of memory on 1 GiB RAM), and install Docker, Docker Compose, and AWS CLI v2:

```bash
ssh -i <path-to-key.pem> ubuntu@<EC2-PUBLIC-IP>
```

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

sudo apt-get update
sudo apt-get install -y ca-certificates curl gnupg git unzip netcat-openbsd
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"
sudo systemctl enable --now docker

curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o "awscliv2.zip"
unzip -q awscliv2.zip
sudo ./aws/install
rm -rf aws awscliv2.zip
```

Log out (`exit`) and reconnect over SSH so the `docker` group takes effect, then check the runtime and IAM role:

```bash
docker --version
docker compose version
aws --version
aws sts get-caller-identity
```

### 7. Build, Push to ECR, and Restrict IAM Role
Clone the repository and push both images to `ap-southeast-1`:

```bash
git clone <REPOSITORY-URL>
cd Cloud-Computing-Project
chmod +x scripts/*.sh
AWS_REGION=ap-southeast-1 IMAGE_TAG=v1 ./scripts/push-ecr.sh
```

After both `v1` images appear in ECR, update `it-ticketing-ec2-ecr-role` in IAM by removing `AmazonEC2ContainerRegistryPowerUser` and attaching `AmazonEC2ContainerRegistryReadOnly`.

### 8. Configure Environment and Start Containers
Verify private connectivity from EC2 to RDS on port 3306, then create `.env`:

```bash
nc -zv -w 5 <RDS-ENDPOINT> 3306
cp .env.example .env
chmod 600 .env
nano .env
```

Set the runtime values in `.env`:

```env
DB_HOST=<RDS-ENDPOINT>
DB_PORT=3306
DB_USER=admin
DB_PASSWORD=<RDS-MASTER-PASSWORD>
DB_NAME=ticketing_db
DB_SSL=true
PORT=3000
FRONTEND_PORT=80
BACKEND_IMAGE=<AWS-ACCOUNT-ID>.dkr.ecr.ap-southeast-1.amazonaws.com/it-ticketing-backend:v1
FRONTEND_IMAGE=<AWS-ACCOUNT-ID>.dkr.ecr.ap-southeast-1.amazonaws.com/it-ticketing-frontend:v1
```

The backend uses `mysql2` v3 (compatible with MySQL 8.4 `caching_sha2_password`), connects over RDS TLS via `DB_SSL=true`, and runs `CREATE TABLE IF NOT EXISTS SupportTicket` automatically on startup so no manual SQL migration step is required.

Authenticate Docker with the read-only EC2 role, pull from ECR, and start the stack:

```bash
AWS_REGION=ap-southeast-1
AWS_ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
aws ecr get-login-password --region "$AWS_REGION" | \
  docker login --username AWS --password-stdin "${AWS_ACCOUNT_ID}.dkr.ecr.${AWS_REGION}.amazonaws.com"

docker compose pull
docker compose up -d --no-build
docker ps
```

### 9. Verification
Run the functionality, RBAC, persistence, recovery, and network isolation checks:

```bash
# On EC2
curl -i http://<EC2-PUBLIC-IP>/health
./scripts/test-api.sh http://<EC2-PUBLIC-IP>
./scripts/test-recovery.sh http://localhost
```

```powershell
# From an external workstation (both must fail / time out)
curl.exe -v --connect-timeout 5 http://<EC2-PUBLIC-IP>:3000/health
Test-NetConnection -ComputerName <RDS-ENDPOINT> -Port 3306
```

Test logs and screenshots are recorded in [docs/testing-evidence.md](docs/testing-evidence.md).

---

## AWS Resource Cleanup

Resources must be deleted in dependency order. Stopping RDS only pauses billing for 7 consecutive days before AWS automatically restarts the instance, so the database should be deleted outright once no longer needed.

1. **Delete RDS (`it-ticketing-db`):** Under **RDS -> Databases**, delete `it-ticketing-db` with **Create final snapshot** and **Retain automated backups** unchecked. Wait until deletion finishes and confirm **RDS -> Snapshots** is empty.
2. **Terminate EC2 (`it-ticketing-ec2`):** Under **EC2 -> Instances**, terminate `it-ticketing-ec2`. Verify under **EC2 -> Volumes** and **EC2 -> Elastic IPs** that no 20 GiB EBS volume or unattached public IPv4 address remains.
3. **Delete ECR Repositories:** Remove both repositories and their stored images:
   ```bash
   aws ecr delete-repository --repository-name it-ticketing-backend --force --region ap-southeast-1
   aws ecr delete-repository --repository-name it-ticketing-frontend --force --region ap-southeast-1
   ```
4. **Delete DB Subnet Group:** Under **RDS -> Subnet groups**, delete `it-ticketing-private-db-subnets` (requires step 1 to finish first).
5. **Delete Security Groups:** Under **VPC -> Security groups**, delete `it-ticketing-rds-sg` first, then `it-ticketing-ec2-sg` (`it-ticketing-rds-sg` references `it-ticketing-ec2-sg`).
6. **Delete VPC:** Under **VPC -> Your VPCs**, delete `it-ticketing-vpc` (removes attached subnets, route tables, and the Internet Gateway).
7. **Delete IAM Role and Key Pair:** Delete `it-ticketing-ec2-ecr-role` in **IAM -> Roles** and `it-ticketing-key` in **EC2 -> Key Pairs**.
8. **Check Billing:** Confirm in **AWS Billing and Cost Management** that no active instances, databases, snapshots, or ECR storage remain.
