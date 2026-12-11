# Architecture Design: Containerized IT Support Ticketing System

This document details the final as-built cloud architecture deployed on AWS (Track B: Containers + RDS), including network isolation, security boundaries, IAM design, request flows, and architectural trade-offs.

---

## 1. As-Built Cloud Architecture Diagram

```mermaid
flowchart TD
    Dev["Developer Workstation"] -->|"docker build + push (IAM CLI)"| ECR["Amazon ECR (Private Repos: backend, frontend)"]
    User["Requester / IT Support Staff (Browser / curl)"] -->|"HTTP :80"| IGW["Internet Gateway"]

    subgraph AWS["AWS Cloud (Personal Account)"]
        IAM["IAM Role: it-ticketing-ec2-ecr-role (AmazonEC2ContainerRegistryReadOnly)"]
        ECR -.->|"Authorized docker pull"| EC2
        IAM -.->|"Attached Instance Profile"| EC2

        subgraph VPC["Amazon VPC"]
            IGW --> RT["Public Route Table (0.0.0.0/0 -> IGW)"]
            RT --> PubSub

            subgraph PubSub["Public Subnet (AZ-1)"]
                EC2SG["EC2 Security Group (Inbound: 80 from 0.0.0.0/0, 22 from My IP)"]
                EC2SG -.-> EC2

                subgraph EC2["Amazon EC2 (t3.micro / t2.micro, Docker Compose)"]
                    subgraph DockerNet["Internal Bridge Network (ticketing-net)"]
                        FE["Frontend Container: React + Nginx (Host :80 -> Container :80)"]
                        BE["Backend Container: Node.js + Express (Internal :3000 only)"]
                        FE -->|"Reverse Proxy /api/* and /health"| BE
                    end
                end
            end

            RDSSG["RDS Security Group (Inbound: TCP :3306 from EC2 SG ONLY)"]
            RDSSG -.-> RDS

            subgraph DBGroup["Private DB Subnet Group (2 AZs, No Public Access)"]
                subgraph PrivA["Private Subnet A (AZ-1)"]
                    RDS[("Amazon RDS for MySQL (db.t3.micro, SupportTicket Table, :3306)")]
                end
                subgraph PrivB["Private Subnet B (AZ-2)"]
                    Standby["Secondary AZ Subnet (Required by RDS Subnet Group)"]
                end
            end

            BE -->|"Parameterized SQL (TCP :3306)"| RDS
        end
    end
```

---

## 2. Request and Data Flow

```mermaid
sequenceDiagram
    actor Client as Requester / IT Staff
    participant Nginx as Frontend Container (Nginx :80)
    participant API as Backend Container (Express :3000)
    participant RDS as Amazon RDS MySQL (:3306)

    Client->>Nginx: GET / (React UI)
    Nginx-->>Client: Static HTML/JS/CSS Bundle

    Client->>Nginx: GET /health
    Nginx->>API: Proxy GET /health
    API->>RDS: SELECT 1 AS ok
    RDS-->>API: Row { ok: 1 }
    API-->>Nginx: 200 OK { database: "connected" }
    Nginx-->>Client: 200 OK

    Client->>Nginx: POST /api/tickets (x-user-role: requester)
    Nginx->>API: Proxy POST /api/tickets
    API->>RDS: INSERT INTO SupportTicket (...) VALUES (?, ...)
    RDS-->>API: Insert OK
    API-->>Nginx: 201 Created { ticket }
    Nginx-->>Client: 201 Created

    Client->>Nginx: PUT /api/tickets/:id (x-user-role: staff)
    Nginx->>API: Proxy PUT /api/tickets/:id
    API->>RDS: UPDATE SupportTicket SET ... WHERE ticketId = ?
    RDS-->>API: Update OK
    API-->>Nginx: 200 OK { ticket }
    Nginx-->>Client: 200 OK
```

---

## 3. Network, Security Group, and IAM Design

### 3.1. VPC Subnet Strategy (Zero NAT Gateway Cost)
- **Public Subnet (AZ-1):** Hosts the single EC2 instance with a public IPv4 address and route `0.0.0.0/0 -> Internet Gateway`. This lets the EC2 instance pull images from Amazon ECR and serve port `80` directly without paying for a NAT Gateway.
- **Private Subnet A (AZ-1) and Private Subnet B (AZ-2):** Grouped into an **RDS DB Subnet Group** with `Publicly accessible = No` and no route to an Internet Gateway. The backend container on EC2 communicates with RDS over private VPC networking.

### 3.2. Security Group Matrix

| Security Group | Attached Resource | Inbound Rules | Outbound Rules | Security Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `it-ticketing-ec2-sg` | EC2 Instance | TCP `80` from `0.0.0.0/0`<br>TCP `22` from `<My-IP>/32` | All outbound (`0.0.0.0/0`) for ECR pulls, OS packages, and VPC traffic | Exposes only the Nginx reverse proxy publicly; restricts SSH to administrator IP; blocks direct public access to port `3000`. |
| `it-ticketing-rds-sg` | RDS MySQL Instance | TCP `3306` from `it-ticketing-ec2-sg` (SG reference) | Default outbound | Guarantees that ONLY the EC2 application host can reach MySQL; blocks all direct internet connections to the database. |

### 3.3. IAM Least-Privilege Access
- **EC2 Instance Profile (`it-ticketing-ec2-ecr-role`):** Attached directly to the EC2 instance with the AWS managed policy `AmazonEC2ContainerRegistryReadOnly`. The EC2 host obtains temporary credentials automatically via IMDSv2 to run `aws ecr get-login-password` and `docker pull`, eliminating static AWS access keys on the server.
- **Developer Push Access:** Local Docker builds push images to ECR using a dedicated least-privilege IAM identity (never the AWS root user), and no AWS credentials or `.env` files are ever committed to Git.

### 3.4. Container & Application Hardening
- **Internal-only backend:** In [docker-compose.yml](../docker-compose.yml), `backend` uses `expose: ["3000"]` (no host `ports:` binding), runs as non-root `USER node`, and is reachable only through Nginx on the `ticketing-net` Docker bridge network.
- **Resilience:** Both containers use `restart: always`, and [frontend/nginx.conf](../frontend/nginx.conf) configures Docker's embedded DNS resolver (`127.0.0.11 valid=10s`) so Nginx re-resolves the backend container IP automatically after crashes or restarts.
- **SQL Injection Prevention:** All database queries use `mysql2` prepared statements (`db.execute` with `?` placeholders) plus strict server-side input validation.

---

## 4. Architecture Selection Rationale & Trade-offs

### Why Track B (Containers on EC2 + Amazon RDS)?

| Dimension | Track A: Cloud VM (EC2 + RDS, Bare-Metal) | Track B: Containers (EC2 + Docker/ECR + RDS) **[Selected]** | Track C: Serverless (API Gateway + Lambda + DynamoDB) |
| :--- | :--- | :--- | :--- |
| **Environment Portability** | Manual Node/Nginx installation on host; higher risk of configuration drift | Identical Docker images run locally and on EC2; immutable versioned artifacts in ECR | Managed runtime, but tied tightly to AWS Lambda handler patterns |
| **Data Model Fit** | Strong relational fit (RDS MySQL) | Strong relational fit (RDS MySQL) for structured `SupportTicket` enums, filters, and timestamps | Requires NoSQL access-pattern redesign (GSIs) in DynamoDB for multi-field filtering |
| **Operational Isolation** | Frontend and backend share host OS dependencies | Isolated containers + internal Docker bridge network + automated `restart: always` recovery | Fully managed scaling, zero server patching |
| **Cost & Free Tier** | Low (`t3.micro` + `db.t3.micro`) | Low (`t3.micro` + `db.t3.micro` + ECR Free Tier 500 MB) | Very low at small traffic (pay-per-request) |
| **Migration Path** | Harder to containerize later | Seamless future upgrade to Amazon ECS Fargate or EKS without rewriting app code | Lock-in to serverless framework/event model |

### Key Trade-offs of the Chosen Design
1. **Single EC2 Instance vs. Load-Balanced Auto Scaling:** Running Docker Compose on one `t3.micro`/`t2.micro` EC2 instance stays within AWS Free Tier and keeps deployment simple, at the cost of a single compute failure domain (mitigated at the container layer by `restart: always`, and at the data layer by externalizing state to Amazon RDS).
2. **HTTP (:80) vs. HTTPS (:443):** Serving HTTP directly on EC2 avoids needing a custom domain and Application Load Balancer (ALB) for this academic demo. In production, placing an **ALB with AWS Certificate Manager (ACM)** TLS termination in front of private EC2/ECS targets would encrypt traffic in transit and keep compute instances in private subnets.
3. **Single-AZ RDS vs. Multi-AZ RDS:** RDS is deployed in a 2-AZ Private DB Subnet Group (satisfying subnet group requirements) with Single-AZ compute to stay Free-Tier eligible. Enabling Multi-AZ in production would provide automatic database failover.
4. **`.env` on EC2 vs. AWS Secrets Manager:** Credentials are stored outside Git in an EC2-local `.env` file (`chmod 600`). In production, migrating database credentials to **AWS Secrets Manager** with automatic rotation would further reduce operational risk.
