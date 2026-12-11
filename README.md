# Containerized IT Support Ticketing System

## 1. Project Overview

The Containerized IT Support Ticketing System is a full-stack IT Service Management (ITSM) web application deployed on Amazon Web Services (AWS) under Track B (Containers with Managed Relational Database). The system centralizes IT incident submission, assignment, prioritization, resolution tracking, and service health monitoring through containerized web and REST API services backed by Amazon RDS for MySQL.

### Core Capabilities
- **Role-Based Workflows (`x-user-role`):**
  - **Requester:** Submits support tickets with auto-generated UUID v4 identifiers, filters personal requests by `requesterId`, confirms and closes `RESOLVED` tickets, and cancels eligible open tickets via soft deletion.
  - **IT Support Staff:** Inspects and filters the full ticket queue (`status`, `priority`, `category`, `requesterId`, `assignedTo`), assigns technicians (automatically transitioning `OPEN` tickets to `ASSIGNED`), updates priority and status, and records resolution notes.
- **Ticket Lifecycle:** `OPEN` -> `ASSIGNED` -> `IN_PROGRESS` -> `RESOLVED` -> `CLOSED` (or `CANCELLED` via soft deletion).
- **Live Health Verification:** `GET /health` executes `SELECT 1` against MySQL/RDS and returns HTTP `200 OK` when connected or HTTP `503 Service Unavailable` when database connectivity fails.

---

## 2. As-Built Cloud Architecture

![alt text](docs/architecture.png)

Detailed sequence diagrams, security group specifications, and architectural trade-offs are documented in [docs/architecture.md](docs/architecture.md).

---

## 3. AWS Services Used

| AWS Service | Configuration | Role in Architecture |
| :--- | :--- | :--- |
| **Amazon VPC** | CIDR `10.0.0.0/16`, 1 Public Subnet (AZ-1), 2 Private Subnets (AZ-1 and AZ-2), 1 Internet Gateway, 0 NAT Gateways | Isolates public compute ingress from private database subnets while avoiding NAT Gateway charges. |
| **Amazon EC2** | 1x `t3.micro` (Ubuntu 24.04 LTS, 20 GiB `gp3`) | Hosts Docker Engine and Docker Compose running the Nginx reverse proxy and internal Express API containers. |
| **Amazon ECR** | 2 Private Repositories (`it-ticketing-backend`, `it-ticketing-frontend`) in `ap-southeast-1` | Stores versioned container images pulled by the EC2 host. |
| **Amazon RDS (MySQL)** | MySQL 8.4, `db.t3.micro` or `db.t4g.micro` (Single-AZ, 20 GiB, `Public access = No`) | Provides persistent relational storage for the `SupportTicket` table within a 2-AZ Private DB Subnet Group. |
| **AWS IAM** | Role `it-ticketing-ec2-ecr-role` with `AmazonEC2ContainerRegistryReadOnly` | Supplies temporary instance-profile credentials for keyless ECR image pulls from EC2. |
| **Security Groups** | `it-ticketing-ec2-sg` and `it-ticketing-rds-sg` | Enforces network access control: TCP `80` public, TCP `22` restricted to administrator IP, TCP `3306` restricted strictly to `it-ticketing-ec2-sg`, and TCP `3000` unexposed externally. |

---

## 4. Repository Structure

```text
Cloud-Computing-Project/
├── backend/                  # Node.js + Express + mysql2 REST API
│   ├── src/
│   │   ├── db.js             # MySQL connection pool, schema initialization, SELECT 1 health check
│   │   ├── server.js         # Express application, /health endpoint, centralized error handling
│   │   └── routes/tickets.js # Parameterized CRUD endpoints, query filters, role validation
│   ├── Dockerfile            # Non-root node:22-alpine container image with HEALTHCHECK
│   └── package.json
├── frontend/                 # React + Vite web interface served by Nginx
│   ├── src/
│   ├── nginx.conf            # Reverse proxy (/api/* and /health -> backend:3000) with Docker DNS
│   ├── Dockerfile            # Multi-stage build (node:22-alpine -> nginx:alpine)
│   └── package.json
├── scripts/
│   ├── test-api.sh           # Automated functionality, RBAC, and health verification script
│   ├── test-recovery.sh      # Automated persistence (down/up) and crash recovery (kill) script
│   └── push-ecr.sh           # Automated linux/amd64 image build and Amazon ECR push script
├── docs/
│   ├── architecture.md       # System architecture, request flows, security matrix, and trade-offs
│   └── testing-evidence.md   # Verification commands and evidence template for all 4 test categories
├── docker-compose.yml        # Production EC2 orchestration (port 80, internal backend, restart: always)
├── docker-compose.local.yml  # Optional local MySQL 8.4 override for pre-deployment testing
├── .env.example              # Environment variable template (contains no secrets)
├── .gitattributes            # Enforces LF line endings for shell scripts
└── .gitignore                # Excludes .env, *.pem, *.key, node_modules, and build artifacts
```

---

## 5. REST API Specification

Role-aware headers: `x-user-role: requester | staff` and `x-requester-id: <requesterId>`.

| Operation | Method | Endpoint | Description |
| :--- | :--- | :--- | :--- |
| **Create** | `POST` | `/api/tickets` | Creates a new ticket with an auto-generated UUID `ticketId` and normalized priority (`Low`, `Medium`, `High`, or `Critical`). |
| **Read (List)** | `GET` | `/api/tickets` | Returns tickets ordered by `createdAt DESC`. Supports query parameters: `requesterId`, `status`, `priority`, `assignedTo`, and `category`. |
| **Read (Single)** | `GET` | `/api/tickets/:ticketId` | Retrieves a single ticket record by its UUID. |
| **Update** | `PUT` | `/api/tickets/:ticketId` | Updates assignment, priority, status, or resolution notes. Automatically transitions `OPEN` -> `ASSIGNED` on assignment and records `resolvedAt` / `closedAt` timestamps. |
| **Delete (Soft)** | `DELETE` | `/api/tickets/:ticketId` | Performs soft deletion by setting `status = 'CANCELLED'` for eligible tickets (rejects `RESOLVED`, `CLOSED`, and `CANCELLED` tickets). |
| **Health Check** | `GET` | `/health` | Verifies backend process liveness and executes `SELECT 1` against MySQL/RDS (`200 OK` or `503 Service Unavailable`). |

### Database Schema (`SupportTicket`)
The `SupportTicket` table is initialized automatically on backend startup by [backend/src/db.js](backend/src/db.js):

| Attribute | Data Type | Constraints |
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
| `resolvedAt` | `DATETIME` | `NULL` (populated when `status -> RESOLVED`) |
| `closedAt` | `DATETIME` | `NULL` (populated when `status -> CLOSED`) |

---

## 6. Local Development and Pre-Deployment Verification

1. Create a local environment file from the template:
   ```bash
   cp .env.example .env
   ```
   Configure `DB_USER`, `DB_PASSWORD`, `DB_NAME=ticketing_db`, `MYSQL_ROOT_PASSWORD`, and `FRONTEND_PORT=8080` in `.env`.
2. Start the application stack with the local MySQL 8.4 override:
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.local.yml up --build -d
   ```
3. Access the application at `http://localhost:8080` and execute the automated verification scripts:
   ```bash
   ./scripts/test-api.sh http://localhost:8080
   ./scripts/test-recovery.sh http://localhost:8080 "-f docker-compose.yml -f docker-compose.local.yml"
   ```

---

## 7. AWS Deployment Procedure (Personal AWS Account, `ap-southeast-1`)

All steps below reflect the current AWS Management Console workflow targeting **Asia Pacific (Singapore) (`ap-southeast-1`)** with zero NAT Gateways. Set the top-right AWS Console region switcher to **`Asia Pacific (Singapore) ap-southeast-1`** before starting Step 1.

> **Cost Control and Billing Safeguards (Read Before Starting):**
> - **Create an AWS Budget first:** Accounts opened after July 15, 2025 operate on AWS's credit-based Free Plan ($100 at sign-up plus up to $100 earned via onboarding activities such as creating a budget, launching EC2, and creating RDS). Older accounts are past the legacy 12-month window and are billed at standard On-Demand rates. Select the RDS `Sandbox` template strictly as a UI shortcut for Single-AZ deployment, then manually confirm micro sizing (`db.t3.micro`/`db.t4g.micro`) and `20 GiB` storage.
> - **Select MySQL 8.4.x exclusively (never MySQL 8.0.x):** Standard support for Amazon RDS MySQL 8.0 ended on July 31, 2026. Any MySQL 8.0 RDS instance automatically incurs an RDS Extended Support surcharge (starting at $0.10/vCPU-hour on top of instance costs). MySQL 8.4 remains under standard support through July 31, 2029.
> - **Monitor ongoing charges:** Same-region Amazon ECR pulls to EC2 in `ap-southeast-1` are free, while private ECR storage is billed at $0.10/GB-month. Public IPv4 addresses cost $0.005/hour (approximately $3.65/month when active 24/7). Stopping an RDS instance does not stop billing permanently: AWS automatically restarts stopped RDS databases after 7 consecutive days. Always execute Section 8 cleanup once testing evidence and demo recordings are complete.

### Step 1: Create Custom VPC and Subnets
1. Open **VPC -> Your VPCs -> Create VPC** and select **VPC and more**.
2. Configure the following fields:
   - **Name tag auto-generation:** `it-ticketing`
   - **IPv4 CIDR block:** `10.0.0.0/16`
   - **Number of Availability Zones (AZs):** `2`
   - **Number of public subnets:** `1` (or `2`)
   - **Number of private subnets:** `2`
   - **NAT gateways ($):** `None`
   - **VPC endpoints:** `None`
   - **DNS options:** Keep both **Enable DNS hostnames** and **Enable DNS resolution** checked.
3. Click **Create VPC** and confirm `it-ticketing-vpc` is created with an Internet Gateway, public route table (`0.0.0.0/0 -> IGW`), and private subnets.

### Step 2: Create Security Groups
1. Open **VPC -> Security groups -> Create security group** to create the EC2 security group:
   - **Security group name:** `it-ticketing-ec2-sg`
   - **Description:** `Public HTTP ingress and restricted SSH for IT Ticketing EC2 host`
   - **VPC:** `it-ticketing-vpc`
   - **Inbound rules:**
     - Rule 1: Type `HTTP`, Port `80`, Source `Anywhere-IPv4` (`0.0.0.0/0`)
     - Rule 2: Type `SSH`, Port `22`, Source `My IP` *(Note: consumer ISPs and campus networks frequently rotate public IP addresses. If SSH times out later, update this rule to your new `My IP` rather than widening port `22` to `0.0.0.0/0`.)*
   - Leave outbound rules at the default (`All traffic` to `0.0.0.0/0`) and click **Create security group**.
2. Click **Create security group** again to create the RDS security group:
   - **Security group name:** `it-ticketing-rds-sg`
   - **Description:** `MySQL port 3306 restricted strictly to EC2 security group`
   - **VPC:** `it-ticketing-vpc`
   - **Inbound rules:**
     - Rule 1: Type `MYSQL/Aurora`, Port `3306`, Source `Custom` -> select the Security Group ID of **`it-ticketing-ec2-sg`**
   - Click **Create security group**.

### Step 3: Create IAM Role and Instance Profile for EC2
1. Open **IAM -> Roles -> Create role**:
   - **Trusted entity type:** `AWS service`
   - **Service or use case:** `EC2` -> click **Next**
2. **Add permissions:**
   - If building and pushing Docker images directly on the EC2 host (recommended when Docker is not installed locally), attach **`AmazonEC2ContainerRegistryPowerUser`** temporarily during Step 8, then replace it with **`AmazonEC2ContainerRegistryReadOnly`** for runtime least privilege.
   - If pushing images from a local workstation that already has Docker installed, attach **`AmazonEC2ContainerRegistryReadOnly`** directly.
3. **Name, review, and create:**
   - **Role name:** `it-ticketing-ec2-ecr-role`
   - Click **Create role**. The AWS Console automatically creates an EC2 Instance Profile with the same name.

### Step 4: Create Private Amazon ECR Repositories
1. Open **Amazon ECR -> Private registry -> Repositories -> Create repository**.
2. Create the backend repository:
   - **Visibility:** `Private`
   - **Repository name:** `it-ticketing-backend`
   - Keep default encryption and click **Create repository**.
3. Repeat for the frontend repository:
   - **Visibility:** `Private`
   - **Repository name:** `it-ticketing-frontend`

### Step 5: Create DB Subnet Group and Amazon RDS for MySQL
1. Open **RDS -> Subnet groups -> Create DB subnet group**:
   - **Name:** `it-ticketing-private-db-subnets`
   - **Description:** `Two-AZ private subnet group for IT Ticketing RDS MySQL`
   - **VPC:** `it-ticketing-vpc`
   - **Add subnets -> Availability Zones:** Select both AZs, then select only the **2 Private Subnets** (`it-ticketing-subnet-private1-...` and `it-ticketing-subnet-private2-...`).
   - Click **Create**.
2. Open **RDS -> Databases -> Create database**:
   - **Choose a database creation method:** `Standard create`
   - **Engine options:** `MySQL` -> select **MySQL `8.4.x` exclusively** (do **not** select MySQL `8.0.x`, which incurs automatic RDS Extended Support surcharges)
   - **Templates:** `Sandbox` (selects Single-AZ deployment; replaces the older `Free tier` template in the current RDS Console)
   - **Settings:**
     - **DB instance identifier:** `it-ticketing-db`
     - **Master username:** `admin`
     - **Credentials management:** `Self managed` (avoids AWS Secrets Manager charges)
     - **Master password:** Enter and confirm a strong password (store securely; never commit to Git)
   - **Instance configuration:** `Burstable classes (includes t classes)` -> `db.t3.micro` or `db.t4g.micro`
   - **Storage:** `20 GiB` General Purpose SSD (`gp3` or `gp2`); lower from `100`/`400 GiB` if prefilled, and **uncheck** `Enable storage autoscaling`
   - **Connectivity:**
     - **Compute resource:** `Don't connect to an EC2 compute resource`
     - **Virtual private cloud (VPC):** `it-ticketing-vpc`
     - **DB subnet group:** `it-ticketing-private-db-subnets`
     - **Public access:** `No`
     - **VPC security group (firewall):** `Choose existing` -> select **`it-ticketing-rds-sg`** and remove `default`
   - **Monitoring:** Select `Standard` Database Insights and **uncheck** `Enable Enhanced monitoring`.
   - **Additional configuration** (expand this section):
     - **Initial database name:** `ticketing_db` (required so the backend pool connects without `ER_BAD_DB_ERROR`)
     - **Backup / Deletion protection:** Uncheck `Enable automated backups` (or set retention to `0 days`) and keep `Enable deletion protection` unchecked for clean teardown.
   - Click **Create database** and wait until status changes to **Available** (typically 5 to 10 minutes).
3. Select `it-ticketing-db` and copy the **Endpoint** under **Connectivity & security** (for example, `it-ticketing-db.xxxxxxxxxxxx.ap-southeast-1.rds.amazonaws.com`).

### Step 6: Launch Amazon EC2 Instance
1. Open **EC2 -> Instances -> Launch instances**:
   - **Name:** `it-ticketing-ec2`
   - **Application and OS Images (AMI):** `Ubuntu Server 24.04 LTS (HVM), SSD Volume Type` (`64-bit (x86)`)
   - **Instance type:** `t3.micro` (avoid legacy `t2.micro`)
   - **Key pair (login):** Create a new RSA `.pem` key pair (for example, `it-ticketing-key.pem`) and store it outside the repository directory.
   - **Network settings -> Edit:**
     - **VPC:** `it-ticketing-vpc`
     - **Subnet:** `it-ticketing-subnet-public1-...` (Public Subnet)
     - **Auto-assign public IP:** `Enable`
     - **Firewall (security groups):** `Select existing security group` -> select **`it-ticketing-ec2-sg`**
   - **Configure storage:** `20 GiB` `gp3` (provides space for container build layers)
   - **Advanced details:**
     - **IAM instance profile:** Select **`it-ticketing-ec2-ecr-role`**
2. Click **Launch instance**, wait for status **Running** (`2/2 checks passed`), and record the **Public IPv4 address**.

### Step 7: Prepare the EC2 Host (Swap, Docker, Compose, and AWS CLI)
1. Connect to the EC2 instance over SSH (from PowerShell or terminal):
   ```bash
   ssh -i <path-to-key.pem> ubuntu@<EC2-PUBLIC-IP>
   ```
2. Add a 2 GiB swap file (prevents out-of-memory errors during React/Vite builds on 1 GiB micro instances) and install Docker Engine, Docker Compose plugin, and AWS CLI v2:
   ```bash
   # Configure 2 GiB swap
   sudo fallocate -l 2G /swapfile
   sudo chmod 600 /swapfile
   sudo mkswap /swapfile
   sudo swapon /swapfile
   echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab

   # Install base tools and Docker Engine + Compose v2 plugin
   sudo apt-get update
   sudo apt-get install -y ca-certificates curl gnupg git unzip netcat-openbsd
   curl -fsSL https://get.docker.com | sudo sh
   sudo usermod -aG docker "$USER"
   sudo systemctl enable --now docker

   # Install AWS CLI v2 (x86_64)
   curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o "awscliv2.zip"
   unzip -q awscliv2.zip
   sudo ./aws/install
   rm -rf aws awscliv2.zip
   ```
3. Disconnect (`exit`) and reconnect via SSH so your shell session activates the `docker` group cleanly, then verify all prerequisites and the attached IAM role:
   ```bash
   docker --version
   docker compose version
   aws --version
   aws sts get-caller-identity
   ```
   Confirm `aws sts get-caller-identity` returns an `Arn` referencing `it-ticketing-ec2-ecr-role`.

### Step 8: Build and Publish Container Images to Amazon ECR (`ap-southeast-1`)
1. Clone your public repository on EC2 and run the ECR publish script:
   ```bash
   git clone <YOUR-PUBLIC-REPOSITORY-URL>
   cd Cloud-Computing-Project
   chmod +x scripts/*.sh
   AWS_REGION=ap-southeast-1 IMAGE_TAG=v1 ./scripts/push-ecr.sh
   ```
   *(If you pushed images from a local workstation instead, simply clone the repository on EC2 and skip running `push-ecr.sh`.)*
2. Verify in the **Amazon ECR Console** (`ap-southeast-1`) that both `it-ticketing-backend:v1` and `it-ticketing-frontend:v1` appear in their private repositories.
3. **Enforce Least Privilege:** If you temporarily attached `AmazonEC2ContainerRegistryPowerUser` in Step 3, open **IAM -> Roles -> `it-ticketing-ec2-ecr-role`**, remove `AmazonEC2ContainerRegistryPowerUser`, and attach **`AmazonEC2ContainerRegistryReadOnly`**.

### Step 9: Configure Environment Variables, Verify RDS Reachability, and Deploy
1. Confirm private VPC connectivity from EC2 to RDS on port `3306`:
   ```bash
   nc -zv -w 5 <RDS-ENDPOINT> 3306
   ```
   Expected output: `Connection to <RDS-ENDPOINT> 3306 port [tcp/mysql] succeeded!`
2. Create and secure the runtime `.env` file on EC2 (never committed to Git):
   ```bash
   cp .env.example .env
   chmod 600 .env
   nano .env
   ```
   Set the following values (using the exact ECR URIs printed by `push-ecr.sh`):
   ```env
   DB_HOST=<RDS-ENDPOINT>
   DB_PORT=3306
   DB_USER=admin
   DB_PASSWORD=<YOUR-RDS-MASTER-PASSWORD>
   DB_NAME=ticketing_db
   DB_SSL=true
   PORT=3000
   FRONTEND_PORT=80
   BACKEND_IMAGE=<AWS-ACCOUNT-ID>.dkr.ecr.ap-southeast-1.amazonaws.com/it-ticketing-backend:v1
   FRONTEND_IMAGE=<AWS-ACCOUNT-ID>.dkr.ecr.ap-southeast-1.amazonaws.com/it-ticketing-frontend:v1
   ```
   *(Notes: The backend uses `mysql2` v3, which natively supports MySQL 8.4 `caching_sha2_password` authentication. Setting `DB_SSL=true` encrypts EC2-to-RDS traffic in transit using RDS TLS at no additional cost. No manual SQL migration is required: on container startup, `backend/src/db.js` connects to `ticketing_db` and automatically runs `CREATE TABLE IF NOT EXISTS SupportTicket` before `/health` returns `200 OK`.)*
3. Authenticate Docker to Amazon ECR using the read-only EC2 IAM role, pull the published images, and start both containers without rebuilding locally:
   ```bash
   AWS_REGION=ap-southeast-1
   AWS_ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
   aws ecr get-login-password --region "$AWS_REGION" | \
     docker login --username AWS --password-stdin "${AWS_ACCOUNT_ID}.dkr.ecr.${AWS_REGION}.amazonaws.com"

   docker compose pull
   docker compose up -d --no-build
   docker ps
   ```
   Confirm `ticketing-backend` transitions to `(healthy)` and `ticketing-frontend` maps `0.0.0.0:80->80/tcp`.

### Step 10: Execute Verification Tests and Capture Evidence
1. **Functionality and Health Verification (on EC2 or local workstation):**
   ```bash
   curl -i http://<EC2-PUBLIC-IP>/health
   ./scripts/test-api.sh http://<EC2-PUBLIC-IP>
   ```
   Open `http://<EC2-PUBLIC-IP>` in a web browser and capture screenshots of the Requester and IT Support Staff workflows.
2. **Data Persistence and Failure/Recovery Verification (on EC2):**
   ```bash
   ./scripts/test-recovery.sh http://localhost
   ```
3. **Security Isolation and RBAC Verification:**
   - **Role-Based Access Control (negative tests):** `./scripts/test-api.sh` automatically verifies that a `requester` receives HTTP `403 Forbidden` when attempting to assign a technician, change priority, or resolve a ticket. You can also capture a standalone negative RBAC check:
     ```bash
     curl -i -X PUT http://<EC2-PUBLIC-IP>/api/tickets/<TICKET-ID> \
       -H "Content-Type: application/json" \
       -H "x-user-role: requester" \
       -d '{"assignedTo":"tech-01","priority":"Critical","status":"RESOLVED"}'
     ```
     Expected result: `HTTP/1.1 403 Forbidden`.
   - **Network Port Isolation (run from your local workstation outside AWS):**
     ```powershell
     # Verify backend port 3000 is unreachable publicly (must time out)
     curl.exe -v --connect-timeout 5 http://<EC2-PUBLIC-IP>:3000/health

     # Verify RDS port 3306 is unreachable from the public internet (TcpTestSucceeded: False)
     Test-NetConnection -ComputerName <RDS-ENDPOINT> -Port 3306
     ```
4. Document all captured logs and screenshots in [docs/testing-evidence.md](docs/testing-evidence.md).

---

## 8. AWS Resource Cleanup Procedure

Execute the following teardown sequence **in order** once all testing evidence and demonstration recordings are finalized. Do not merely stop the RDS database (AWS automatically restarts stopped RDS instances after 7 consecutive days); delete all billable resources completely:

1. **Delete Amazon RDS Database (`it-ticketing-db`):**
   - Open **RDS -> Databases**, select `it-ticketing-db`, and choose **Actions -> Delete**.
   - Deselect **Create final snapshot** and **Retain automated backups**, confirm deletion, and wait until the database disappears from the list. Verify **RDS -> Snapshots** is empty.
2. **Terminate EC2 Instance (`it-ticketing-ec2`):**
   - Open **EC2 -> Instances**, select `it-ticketing-ec2`, and choose **Instance state -> Terminate (delete) instance**.
   - Confirm under **EC2 -> Volumes** that the 20 GiB EBS volume is deleted, and check **EC2 -> Elastic IPs** to confirm no unassociated Elastic IPs remain.
3. **Delete Amazon ECR Repositories:**
   - Delete both `it-ticketing-backend` and `it-ticketing-frontend` (including stored images) in the AWS Console or via AWS CLI:
     ```bash
     aws ecr delete-repository --repository-name it-ticketing-backend --force --region ap-southeast-1
     aws ecr delete-repository --repository-name it-ticketing-frontend --force --region ap-southeast-1
     ```
4. **Delete RDS DB Subnet Group:**
   - Once Step 1 has fully completed, open **RDS -> Subnet groups** and delete `it-ticketing-private-db-subnets`.
5. **Delete Security Groups (Strict Order):**
   - After EC2 and RDS network interfaces are released, open **VPC -> Security groups** and delete **`it-ticketing-rds-sg` first**, then **`it-ticketing-ec2-sg`** (deleting in reverse order fails because `it-ticketing-rds-sg` references `it-ticketing-ec2-sg`).
6. **Delete Custom VPC (`it-ticketing-vpc`):**
   - Open **VPC -> Your VPCs** and delete `it-ticketing-vpc` (this cleans up its subnets, route tables, and Internet Gateway together).
7. **Delete IAM Role and EC2 Key Pair:**
   - Open **IAM -> Roles** and delete `it-ticketing-ec2-ecr-role`.
   - Open **EC2 -> Key Pairs** and delete `it-ticketing-key`.
8. **Confirm Zero Active Billable Resources:**
   - Open **AWS Billing and Cost Management -> Bills** and **Budgets** to verify that no running compute, database, storage, or public IPv4 resources remain active.
