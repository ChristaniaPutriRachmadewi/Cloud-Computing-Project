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

```mermaid
flowchart TD
    Dev["Developer Workstation"] -->|"docker build and push (IAM CLI)"| ECR["Amazon ECR (Private Repositories: backend, frontend)"]
    User["Requester / IT Support Staff (Browser / HTTP Client)"] -->|"HTTP :80"| IGW["Internet Gateway"]

    subgraph AWS["AWS Cloud"]
        IAM["IAM Role: it-ticketing-ec2-ecr-role (AmazonEC2ContainerRegistryReadOnly)"]
        ECR -.->|"Authorized docker pull"| EC2
        IAM -.->|"Attached Instance Profile"| EC2

        subgraph VPC["Amazon VPC (10.0.0.0/16)"]
            IGW --> RT["Public Route Table (0.0.0.0/0 -> IGW)"]
            RT --> PubSub

            subgraph PubSub["Public Subnet (AZ-1)"]
                EC2SG["EC2 Security Group (Inbound: TCP :80 from 0.0.0.0/0, TCP :22 from Admin IP)"]
                EC2SG -.-> EC2

                subgraph EC2["Amazon EC2 Instance (t3.micro / t2.micro, Docker Engine + Compose)"]
                    subgraph DockerNet["Internal Docker Bridge Network (ticketing-net)"]
                        FE["Frontend Container: React Web UI + Nginx (Host :80 -> Container :80)"]
                        BE["Backend Container: Node.js + Express REST API (Internal :3000 Only)"]
                        FE -->|"Reverse Proxy /api/* and /health"| BE
                    end
                end
            end

            RDSSG["RDS Security Group (Inbound: TCP :3306 from EC2 Security Group Only)"]
            RDSSG -.-> RDS

            subgraph DBGroup["Private DB Subnet Group (2 Availability Zones, Public Access Disabled)"]
                subgraph PrivA["Private Subnet A (AZ-1)"]
                    RDS[("Amazon RDS for MySQL (db.t3.micro, SupportTicket Table, :3306)")]
                end
                subgraph PrivB["Private Subnet B (AZ-2)"]
                    Standby["Secondary AZ Private Subnet (Required for RDS Subnet Group)"]
                end
            end

            BE -->|"Parameterized SQL (TCP :3306)"| RDS
        end
    end
```

Detailed sequence diagrams, security group specifications, and architectural trade-offs are documented in [docs/architecture.md](docs/architecture.md).

---

## 3. AWS Services Used

| AWS Service | Configuration | Role in Architecture |
| :--- | :--- | :--- |
| **Amazon VPC** | CIDR `10.0.0.0/16`, 1 Public Subnet (AZ-1), 2 Private Subnets (AZ-1 and AZ-2), 1 Internet Gateway, 0 NAT Gateways | Isolates public compute ingress from private database subnets while avoiding NAT Gateway charges. |
| **Amazon EC2** | 1x `t3.micro` or `t2.micro` (Ubuntu 24.04 LTS or Amazon Linux 2023) | Hosts Docker Engine and Docker Compose running the Nginx reverse proxy and internal Express API containers. |
| **Amazon ECR** | 2 Private Repositories (`it-ticketing-backend`, `it-ticketing-frontend`) | Stores versioned container images pulled by the EC2 host. |
| **Amazon RDS (MySQL)** | MySQL 8.0, `db.t3.micro` (Free Tier template, 20 GiB, Single-AZ, `Public access = No`) | Provides persistent relational storage for the `SupportTicket` table within a 2-AZ Private DB Subnet Group. |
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
├── docker-compose.local.yml  # Optional local MySQL 8.0 override for pre-deployment testing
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
2. Start the application stack with the local MySQL 8.0 override:
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.local.yml up --build -d
   ```
3. Access the application at `http://localhost:8080` and execute the automated verification scripts:
   ```bash
   ./scripts/test-api.sh http://localhost:8080
   ./scripts/test-recovery.sh http://localhost:8080 "-f docker-compose.yml -f docker-compose.local.yml"
   ```

---

## 7. AWS Deployment Procedure

All steps below assume deployment within a single AWS Region (for example, `us-east-1` or `ap-southeast-1`) using Free-Tier eligible instance sizes and zero NAT Gateways.

### Step 1: Provision VPC, Subnets, and DB Subnet Group
1. Navigate to **VPC -> Create VPC** and select **VPC and more**:
   - Name tag: `it-ticketing`
   - IPv4 CIDR block: `10.0.0.0/16`
   - Availability Zones: `2`
   - Public subnets: `1` (or `2`)
   - Private subnets: `2`
   - NAT gateways: **None**
   - VPC endpoints: **None**
   - Enable DNS hostnames and DNS resolution.
2. Navigate to **RDS -> Subnet groups -> Create DB subnet group**:
   - Name: `it-ticketing-private-db-subnets`
   - VPC: `it-ticketing-vpc`
   - Availability Zones: select both Availability Zones and attach only the **2 Private Subnets**.

### Step 2: Configure Security Groups
1. Create **`it-ticketing-ec2-sg`** in `it-ticketing-vpc`:
   - Inbound Rule 1: `HTTP`, TCP `80`, Source `0.0.0.0/0`
   - Inbound Rule 2: `SSH`, TCP `22`, Source **My IP**
2. Create **`it-ticketing-rds-sg`** in `it-ticketing-vpc`:
   - Inbound Rule 1: `MYSQL/Aurora`, TCP `3306`, Source **`it-ticketing-ec2-sg`** (Security Group ID reference)

### Step 3: Create Least-Privilege IAM Role for EC2
1. Navigate to **IAM -> Roles -> Create role**:
   - Trusted entity type: **AWS service -> EC2**
   - Permissions policy: attach **`AmazonEC2ContainerRegistryReadOnly`**
   - Role name: `it-ticketing-ec2-ecr-role`

### Step 4: Provision Amazon RDS for MySQL
1. Navigate to **RDS -> Create database**:
   - Engine type: **MySQL** (MySQL 8.0.x)
   - Template: **Free tier**
   - DB instance identifier: `it-ticketing-db`
   - Master username: `admin` (assign a strong password stored outside version control)
   - DB instance class: `db.t3.micro` (or `db.t4g.micro`)
   - Storage: `20 GiB` (`gp2`/`gp3`), with **Enable storage autoscaling** unchecked
   - Connectivity:
     - VPC: `it-ticketing-vpc`
     - DB subnet group: `it-ticketing-private-db-subnets`
     - Public access: **No**
     - VPC security group: **`it-ticketing-rds-sg`**
   - Additional configuration:
     - Initial database name: **`ticketing_db`**
     - Disable Performance Insights and Enhanced Monitoring to remain within Free Tier limits.
2. Once status reaches **Available**, record the RDS **Endpoint**.

### Step 5: Create Private Amazon ECR Repositories and Publish Images
1. Navigate to **Amazon ECR -> Repositories -> Create repository** (Private) and create:
   - `it-ticketing-backend`
   - `it-ticketing-frontend`
2. Build and push both images from a workstation with Docker and AWS CLI configured:
   ```bash
   export AWS_REGION=us-east-1
   export IMAGE_TAG=v1
   ./scripts/push-ecr.sh
   ```
   *(If building directly on the EC2 host rather than a local workstation, temporarily attach `AmazonEC2ContainerRegistryPowerUser` to `it-ticketing-ec2-ecr-role` during the push step, then revert the role to `AmazonEC2ContainerRegistryReadOnly` for runtime operation.)*

### Step 6: Launch Amazon EC2 and Deploy Services
1. Navigate to **EC2 -> Launch instance**:
   - Name: `it-ticketing-ec2`
   - AMI: **Ubuntu Server 24.04 LTS** (64-bit x86)
   - Instance type: `t3.micro` or `t2.micro`
   - Key pair: select or create an `.pem` key pair (never committed to Git)
   - Network settings:
     - VPC: `it-ticketing-vpc`
     - Subnet: **Public Subnet (AZ-1)**
     - Auto-assign public IP: **Enable**
     - Security group: **`it-ticketing-ec2-sg`**
   - Advanced details -> **IAM instance profile**: **`it-ticketing-ec2-ecr-role`**
2. Connect via SSH and install Docker Engine, Docker Compose plugin, and AWS CLI v2:
   ```bash
   ssh -i <your-key.pem> ubuntu@<EC2-PUBLIC-IP>

   sudo apt-get update
   sudo apt-get install -y ca-certificates curl gnupg git unzip
   curl -fsSL https://get.docker.com | sudo sh
   sudo usermod -aG docker $USER
   sudo systemctl enable --now docker
   newgrp docker

   curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o "awscliv2.zip"
   unzip -q awscliv2.zip && sudo ./aws/install && rm -rf aws awscliv2.zip
   ```
3. Clone the repository and configure runtime environment variables in `.env`:
   ```bash
   git clone <REPOSITORY-URL>
   cd Cloud-Computing-Project
   cp .env.example .env
   chmod 600 .env
   nano .env
   ```
   Populate `DB_HOST` (RDS endpoint), `DB_USER`, `DB_PASSWORD`, `DB_NAME=ticketing_db`, `FRONTEND_PORT=80`, `BACKEND_IMAGE`, and `FRONTEND_IMAGE`.
4. Authenticate Docker to Amazon ECR using the EC2 IAM Role, pull the images, and start the stack:
   ```bash
   AWS_REGION=us-east-1
   AWS_ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
   aws ecr get-login-password --region "$AWS_REGION" | \
     docker login --username AWS --password-stdin "${AWS_ACCOUNT_ID}.dkr.ecr.${AWS_REGION}.amazonaws.com"

   docker compose pull
   docker compose up -d
   docker ps
   ```
5. Execute end-to-end verification and record results in [docs/testing-evidence.md](docs/testing-evidence.md):
   ```bash
   curl -i http://<EC2-PUBLIC-IP>/health
   ./scripts/test-api.sh http://<EC2-PUBLIC-IP>
   ./scripts/test-recovery.sh http://localhost
   ```

---

## 8. AWS Resource Cleanup Procedure

Execute the following teardown sequence after all testing evidence and demonstration recordings have been completed to prevent ongoing billing charges:

1. **Terminate EC2 Compute Resources:**
   - Open **EC2 -> Instances**, select `it-ticketing-ec2`, and choose **Instance state -> Terminate (delete) instance**.
   - Verify under **EC2 -> Volumes** and **EC2 -> Elastic IPs** that no orphaned EBS volumes or unassociated Elastic IPs remain.
2. **Delete Amazon RDS Database and Subnet Group:**
   - Open **RDS -> Databases**, select `it-ticketing-db`, and choose **Actions -> Delete**.
   - Deselect **Create final snapshot** and **Retain automated backups**, then confirm deletion.
   - Once the database instance is removed, delete `it-ticketing-private-db-subnets` under **RDS -> Subnet groups** and verify that **RDS -> Snapshots** is empty.
3. **Remove Amazon ECR Repositories:**
   - Delete both repositories and stored images from the AWS Console or via AWS CLI:
     ```bash
     aws ecr delete-repository --repository-name it-ticketing-backend --force --region us-east-1
     aws ecr delete-repository --repository-name it-ticketing-frontend --force --region us-east-1
     ```
4. **Remove Security Groups and Custom VPC:**
   - After EC2 and RDS network interfaces are released, delete `it-ticketing-rds-sg` and `it-ticketing-ec2-sg` under **VPC -> Security groups**.
   - Delete `it-ticketing-vpc` under **VPC -> Your VPCs** (along with its subnets, route tables, and Internet Gateway).
5. **Remove IAM Role (Optional):**
   - Open **IAM -> Roles** and delete `it-ticketing-ec2-ecr-role`.
6. **Confirm Zero Active Billable Resources:**
   - Review **AWS Billing and Cost Management -> Bills** and **Free Tier** to verify that no running compute, database, storage, or public IP resources remain active.
