# Containerized IT Support Ticketing System (AWS Track B)

A containerized IT Service Management (ITSM) web application deployed on **AWS (Amazon EC2 + Docker Compose + Amazon ECR + Amazon RDS for MySQL)**. Requesters submit, track, close, or cancel IT support requests, while IT Support Staff filter the queue, assign technicians, prioritize issues, update lifecycle statuses, and record resolutions.

---

## Features & Ticket Lifecycle

- **Role-Based Workflows (`x-user-role`):**
  - **Requester:** Submit new tickets (UUID auto-generated), filter personal tickets by `requesterId`, confirm & close `RESOLVED` tickets, and soft-cancel eligible open tickets.
  - **IT Support Staff:** View and filter the full ticket queue (`status`, `priority`, `category`, `requesterId`, `assignedTo`), assign technicians (auto-transitions `OPEN` to `ASSIGNED`), update priority/status, and record resolution notes.
- **Lifecycle Status Flow:** `OPEN` -> `ASSIGNED` -> `IN_PROGRESS` -> `RESOLVED` -> `CLOSED` (or `CANCELLED` via soft delete).
- **Live Health Monitoring:** `GET /health` runs `SELECT 1` against MySQL/RDS and returns `200 OK` (`database: "connected"`) or `503 Service Unavailable`.

---

## As-Built Cloud Architecture

```mermaid
flowchart TD
    Dev["Developer Workstation"] -->|"docker build + push (IAM CLI)"| ECR["Amazon ECR (Private Repos)"]
    User["Requester / IT Staff (Browser / curl)"] -->|"HTTP :80"| IGW["Internet Gateway"]

    subgraph AWS["AWS Cloud"]
        IAM["IAM Role: it-ticketing-ec2-ecr-role (ECR ReadOnly)"]
        ECR -.->|"Authorized docker pull"| EC2
        IAM -.->|"Instance Profile"| EC2

        subgraph VPC["Amazon VPC"]
            IGW --> RT["Public Route Table (0.0.0.0/0 -> IGW)"]
            RT --> PubSub

            subgraph PubSub["Public Subnet (AZ-1)"]
                EC2SG["EC2 Security Group (80 public, 22 My IP)"] -.-> EC2
                subgraph EC2["Amazon EC2 (t3.micro / t2.micro + Docker Compose)"]
                    FE["Frontend: React + Nginx (:80)"] -->|"Proxy /api/* & /health"| BE["Backend: Express API (Internal :3000)"]
                end
            end

            RDSSG["RDS Security Group (3306 from EC2 SG ONLY)"] -.-> RDS
            subgraph DBGroup["Private DB Subnet Group (2 AZs, No Public Access)"]
                RDS[("Amazon RDS MySQL (db.t3.micro, :3306)")]
            end

            BE -->|"Parameterized SQL (TCP :3306)"| RDS
        end
    end
```

For detailed request sequence diagrams, security group matrix, and Track B vs. Track A/C trade-offs, see [docs/architecture.md](docs/architecture.md).

---

## AWS Services Used (Personal Account / Free-Tier Friendly)

| AWS Service | Configuration | Purpose |
| :--- | :--- | :--- |
| **Amazon VPC** | 1 Public Subnet (AZ-1) + 2 Private Subnets (AZ-1 & AZ-2), 1 Internet Gateway, **0 NAT Gateways** | Network isolation between public compute and private database without NAT Gateway costs. |
| **Amazon EC2** | 1x `t3.micro` or `t2.micro` (Ubuntu 24.04 LTS or Amazon Linux 2023) | Hosts Docker Engine & Docker Compose running the Nginx frontend and internal Express backend. |
| **Amazon ECR** | 2 Private Repositories (`it-ticketing-backend`, `it-ticketing-frontend`) | Stores versioned, immutable Docker images pulled by EC2. |
| **Amazon RDS (MySQL)** | `db.t3.micro` (MySQL 8.0, Free Tier template, 20 GB, Single-AZ, `Public access = No`) | Managed relational storage for the `SupportTicket` table inside a 2-AZ Private DB Subnet Group. |
| **AWS IAM** | Role `it-ticketing-ec2-ecr-role` with `AmazonEC2ContainerRegistryReadOnly` | Grants EC2 temporary keyless credentials via Instance Profile to pull private ECR images. |
| **Security Groups** | `it-ticketing-ec2-sg` and `it-ticketing-rds-sg` | Enforces least-privilege network access (port `80` public, `22` My IP, `3306` from EC2 SG only, `3000` internal only). |

---

## Repository Structure

```text
Cloud-Computing-Project/
├── backend/                  # Node.js + Express + mysql2 REST API
│   ├── src/
│   │   ├── db.js             # MySQL pool, auto table init, SELECT 1 health check
│   │   ├── server.js         # Express app, /health, error handling, graceful shutdown
│   │   └── routes/tickets.js # Parameterized CRUD API + role guards + filters
│   ├── Dockerfile            # Non-root node:22-alpine image with HEALTHCHECK
│   └── package.json
├── frontend/                 # React + Vite Web UI served by Nginx
│   ├── src/
│   ├── nginx.conf            # Reverse proxy (/api/* & /health -> backend:3000) + Docker DNS
│   ├── Dockerfile            # Multi-stage build (node:22-alpine -> nginx:alpine)
│   └── package.json
├── scripts/
│   ├── test-api.sh           # Automated 11-check CRUD, RBAC & health verification
│   ├── test-recovery.sh      # Automated persistence (down/up) & crash recovery (kill) test
│   └── push-ecr.sh           # Build, tag & push images to private Amazon ECR
├── docs/
│   ├── architecture.md       # Detailed architecture, sequence diagram & trade-offs
│   ├── testing-evidence.md   # Template & commands for all 4 test evidence categories
│   └── demo-script.md        # 3-5 minute demo video walkthrough script
├── docker-compose.yml        # Production / EC2 orchestration (port 80, restart: always)
├── docker-compose.local.yml  # Optional local MySQL 8 override for pre-AWS testing
├── .env.example              # Environment variable template (NO SECRETS)
├── .gitattributes            # Enforces LF line endings for shell scripts
└── .gitignore                # Excludes .env, *.pem, *.key, node_modules, dist
```

---

## REST API Endpoints

Optional headers for role-based enforcement: `x-user-role: requester | staff`, `x-requester-id: <requesterId>`.

| Operation | Method | Endpoint | Description |
| :--- | :--- | :--- | :--- |
| **Create** | `POST` | `/api/tickets` | Submit a new support ticket (auto-generates UUID `ticketId`; normalizes `priority` to `Low`, `Medium`, `High`, or `Critical`). |
| **Read (List)** | `GET` | `/api/tickets` | List tickets sorted newest-first. Optional query filters: `requesterId`, `status`, `priority`, `assignedTo`, `category`. |
| **Read (Single)** | `GET` | `/api/tickets/:ticketId` | Retrieve a single ticket by UUID. |
| **Update** | `PUT` | `/api/tickets/:ticketId` | Staff updates `assignedTo`, `priority`, `status`, `resolutionNote` (auto-sets `ASSIGNED`, `resolvedAt`, `closedAt`); Requester may close `RESOLVED` tickets. |
| **Delete (Soft)** | `DELETE` | `/api/tickets/:ticketId` | Soft-cancels an eligible ticket by setting `status = 'CANCELLED'` (blocks `RESOLVED`, `CLOSED`, `CANCELLED`). |
| **Health Check** | `GET` | `/health` | Verifies API container and live MySQL/RDS connectivity (`200 OK` or `503 Service Unavailable`). |

### Database Schema (`SupportTicket`)
Auto-created by [backend/src/db.js](backend/src/db.js) on backend startup:

| Column | Type | Constraints |
| :--- | :--- | :--- |
| `ticketId` | `CHAR(36)` | `PRIMARY KEY` (UUID v4) |
| `requesterId` | `VARCHAR(100)` | `NOT NULL`, indexed |
| `requesterName` | `VARCHAR(150)` | `NOT NULL` |
| `title` | `VARCHAR(200)` | `NOT NULL` |
| `description` | `TEXT` | `NOT NULL` |
| `category` | `VARCHAR(50)` | `NOT NULL` |
| `priority` | `ENUM('Low','Medium','High','Critical')` | `NOT NULL DEFAULT 'Medium'`, indexed |
| `status` | `ENUM('OPEN','ASSIGNED','IN_PROGRESS','RESOLVED','CLOSED','CANCELLED')` | `NOT NULL DEFAULT 'OPEN'`, indexed |
| `assignedTo` | `VARCHAR(100)` | `NULL` |
| `resolutionNote` | `TEXT` | `NULL` |
| `createdAt` | `DATETIME` | `NOT NULL DEFAULT CURRENT_TIMESTAMP`, indexed |
| `updatedAt` | `DATETIME` | `NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP` |
| `resolvedAt` | `DATETIME` | `NULL` (auto-set when `status -> RESOLVED`) |
| `closedAt` | `DATETIME` | `NULL` (auto-set when `status -> CLOSED`) |

---

## Local Development & Pre-AWS Testing

1. Copy the environment template and set local values:
   ```bash
   cp .env.example .env
   ```
   In `.env`, set `DB_USER`, `DB_PASSWORD`, `DB_NAME=ticketing_db`, `MYSQL_ROOT_PASSWORD`, and `FRONTEND_PORT=8080`.
2. Start the full stack with the local MySQL 8 container override:
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.local.yml up --build -d
   ```
3. Open `http://localhost:8080` and run the automated test suite:
   ```bash
   ./scripts/test-api.sh http://localhost:8080
   ./scripts/test-recovery.sh http://localhost:8080 "-f docker-compose.yml -f docker-compose.local.yml"
   ```

---

## Step-by-Step AWS Deployment Guide (Personal AWS Account)

> **Cost Safety Note:** Stay in a single region (e.g., `us-east-1` or `ap-southeast-1`), select **Free Tier** options, do **not** create a NAT Gateway, and follow the Cleanup section right after capturing evidence and recording your demo video.

### Step 1: VPC, Subnets & DB Subnet Group
1. Open **VPC -> Create VPC** (choose **VPC and more**):
   - Name tag: `it-ticketing`
   - IPv4 CIDR: `10.0.0.0/16`
   - Number of Availability Zones: `2`
   - Number of public subnets: `1` (or `2`)
   - Number of private subnets: `2`
   - NAT gateways: **None** (avoids ~$32/month NAT Gateway charges)
   - VPC endpoints: **None**
   - Enable DNS hostnames and DNS resolution.
2. Open **RDS -> Subnet groups -> Create DB subnet group**:
   - Name: `it-ticketing-private-db-subnets`
   - VPC: `it-ticketing-vpc`
   - Availability Zones: select both AZs and add the **2 Private Subnets** only.

### Step 2: Security Groups
1. Create **`it-ticketing-ec2-sg`** in `it-ticketing-vpc`:
   - Inbound Rule 1: `HTTP`, TCP `80`, Source `0.0.0.0/0`
   - Inbound Rule 2: `SSH`, TCP `22`, Source **My IP**
2. Create **`it-ticketing-rds-sg`** in `it-ticketing-vpc`:
   - Inbound Rule 1: `MYSQL/Aurora`, TCP `3306`, Source **`it-ticketing-ec2-sg`** (select the Security Group ID, NOT `0.0.0.0/0`)

### Step 3: Least-Privilege IAM Role for EC2
1. Open **IAM -> Roles -> Create role**:
   - Trusted entity: **AWS service -> EC2**
   - Permissions policy: attach **`AmazonEC2ContainerRegistryReadOnly`**
   - Role name: `it-ticketing-ec2-ecr-role`

### Step 4: Provision Amazon RDS for MySQL
1. Open **RDS -> Create database**:
   - Engine: **MySQL** (MySQL 8.0.x)
   - Templates: **Free tier**
   - DB instance identifier: `it-ticketing-db`
   - Master username: `admin` (choose a strong password and store it securely; never commit it)
   - Instance class: `db.t3.micro` (or `db.t4g.micro`)
   - Storage: `20 GiB` gp2/gp3; **uncheck Enable storage autoscaling**
   - Connectivity:
     - VPC: `it-ticketing-vpc`
     - DB subnet group: `it-ticketing-private-db-subnets`
     - Public access: **No**
     - VPC security group: **`it-ticketing-rds-sg`** (remove default SG)
   - Additional configuration:
     - Initial database name: **`ticketing_db`**
     - Disable automated backups (0 days) or keep minimal, disable Performance Insights and Enhanced Monitoring to stay within Free Tier.
2. Wait until status is **Available**, then copy the **Endpoint** (e.g., `it-ticketing-db.xxxxxx.us-east-1.rds.amazonaws.com`).

### Step 5: Create Private Amazon ECR Repositories & Push Images
1. Open **Amazon ECR -> Repositories -> Create repository** (Private) twice:
   - `it-ticketing-backend`
   - `it-ticketing-frontend`
2. Build and push both images from your workstation (or directly on the EC2 instance if Docker is not installed locally; see Step 6 alternative):
   ```bash
   export AWS_REGION=us-east-1
   export IMAGE_TAG=v1
   ./scripts/push-ecr.sh
   ```
   *(If building on EC2 instead of your workstation, attach `AmazonEC2ContainerRegistryPowerUser` temporarily while running `./scripts/push-ecr.sh`, then revert the EC2 role to `AmazonEC2ContainerRegistryReadOnly` for runtime least privilege.)*

### Step 6: Launch Amazon EC2 & Deploy Containers
1. Open **EC2 -> Launch instance**:
   - Name: `it-ticketing-ec2`
   - AMI: **Ubuntu Server 24.04 LTS** (64-bit x86, Free Tier eligible)
   - Instance type: `t3.micro` or `t2.micro`
   - Key pair: Create or select an `.pem` key pair (never commit `.pem` to Git)
   - Network settings:
     - VPC: `it-ticketing-vpc`
     - Subnet: **Public Subnet (AZ-1)**
     - Auto-assign public IP: **Enable**
     - Firewall: Select existing security group **`it-ticketing-ec2-sg`**
   - Advanced details -> **IAM instance profile**: select **`it-ticketing-ec2-ecr-role`**
2. SSH into EC2 and install Docker, Docker Compose plugin, and AWS CLI:
   ```bash
   ssh -i your-key.pem ubuntu@<EC2-PUBLIC-IP>

   sudo apt-get update
   sudo apt-get install -y ca-certificates curl gnupg git unzip
   curl -fsSL https://get.docker.com | sudo sh
   sudo usermod -aG docker $USER
   sudo systemctl enable --now docker
   # Re-login or run `newgrp docker` so docker runs without sudo
   newgrp docker

   # Install AWS CLI v2
   curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o "awscliv2.zip"
   unzip -q awscliv2.zip && sudo ./aws/install && rm -rf aws awscliv2.zip
   ```
3. Clone this repository and create `.env` on EC2 (never committed to Git):
   ```bash
   git clone <YOUR-PUBLIC-REPO-URL>
   cd Cloud-Computing-Project
   cp .env.example .env
   chmod 600 .env
   nano .env
   ```
   Update `.env` with your RDS Endpoint (`DB_HOST`), `DB_USER`, `DB_PASSWORD`, `DB_NAME=ticketing_db`, `FRONTEND_PORT=80`, and your ECR image URIs (`BACKEND_IMAGE`, `FRONTEND_IMAGE`).
4. Authenticate to Amazon ECR using the attached EC2 IAM Role, pull images, and start the stack:
   ```bash
   AWS_REGION=us-east-1
   AWS_ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
   aws ecr get-login-password --region "$AWS_REGION" | \
     docker login --username AWS --password-stdin "${AWS_ACCOUNT_ID}.dkr.ecr.${AWS_REGION}.amazonaws.com"

   docker compose pull
   docker compose up -d
   docker ps
   ```
5. Verify live deployment:
   ```bash
   curl -i http://<EC2-PUBLIC-IP>/health
   ./scripts/test-api.sh http://<EC2-PUBLIC-IP>
   ./scripts/test-recovery.sh http://localhost
   ```

---

## Testing & Demo Deliverables

- **Testing Evidence Guide & Logs:** [docs/testing-evidence.md](docs/testing-evidence.md)
- **Demo Video Script (3–5 minutes):** [docs/demo-script.md](docs/demo-script.md)
- **Architecture & Trade-offs:** [docs/architecture.md](docs/architecture.md)

---

## Step-by-Step AWS Resource Cleanup Guide

Run these steps **in order** immediately after capturing all evidence screenshots/logs and recording your demo video to avoid unexpected billing on your personal AWS account:

1. **Terminate EC2 Instance:**
   - **EC2 -> Instances** -> select `it-ticketing-ec2` -> **Instance state -> Terminate (delete) instance**.
   - Confirm under **EC2 -> Volumes** that the root EBS volume is deleted, and under **EC2 -> Elastic IPs** that no unattached Elastic IPs remain.
2. **Delete Amazon RDS Database:**
   - **RDS -> Databases** -> select `it-ticketing-db` -> **Actions -> Delete**.
   - **Uncheck** *Create final snapshot* and **uncheck** *Retain automated backups* -> acknowledge and delete.
   - Once deleted, remove `it-ticketing-private-db-subnets` under **RDS -> Subnet groups** and verify **RDS -> Snapshots** is empty.
3. **Delete Amazon ECR Repositories:**
   - **ECR -> Repositories** -> delete `it-ticketing-backend` and `it-ticketing-frontend` (use force delete to remove stored images).
   - Or via AWS CLI:
     ```bash
     aws ecr delete-repository --repository-name it-ticketing-backend --force --region us-east-1
     aws ecr delete-repository --repository-name it-ticketing-frontend --force --region us-east-1
     ```
4. **Delete Security Groups & Custom VPC:**
   - Wait for EC2 and RDS deletion to complete so ENIs are released.
   - Delete `it-ticketing-rds-sg` and `it-ticketing-ec2-sg` under **VPC -> Security groups**.
   - Delete `it-ticketing-vpc` under **VPC -> Your VPCs** (deletes attached subnets, route tables, and IGW).
5. **Delete IAM Role (Optional):**
   - **IAM -> Roles** -> delete `it-ticketing-ec2-ecr-role`.
6. **Final Billing Sanity Check:**
   - Open **AWS Billing and Cost Management -> Bills** and **Free Tier** to confirm 0 active running instances/databases and no lingering storage or EIP charges.
