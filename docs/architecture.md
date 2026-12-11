# System Architecture Documentation: Containerized IT Support Ticketing System

## 1. Overview

This document specifies the as-built cloud architecture for the Containerized IT Support Ticketing System deployed on Amazon Web Services (AWS) under Track B (Containers with Managed Relational Database). The design separates public web ingress, internal application logic, and private relational persistence across isolated network tiers using least-privilege security groups and Identity and Access Management (IAM) roles.

---

## 2. As-Built Cloud Architecture Diagram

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

---

## 3. Request and Data Flow

```mermaid
sequenceDiagram
    actor Client as Requester / IT Support Staff
    participant Nginx as Frontend Container (Nginx :80)
    participant API as Backend Container (Express :3000)
    participant RDS as Amazon RDS for MySQL (:3306)

    Client->>Nginx: GET / (Web Application)
    Nginx-->>Client: Static React Bundle (HTML, CSS, JS)

    Client->>Nginx: GET /health
    Nginx->>API: Proxy GET /health
    API->>RDS: SELECT 1 AS ok
    RDS-->>API: Result { ok: 1 }
    API-->>Nginx: 200 OK { status: "OK", database: "connected" }
    Nginx-->>Client: 200 OK

    Client->>Nginx: POST /api/tickets (x-user-role: requester)
    Nginx->>API: Proxy POST /api/tickets
    API->>RDS: INSERT INTO SupportTicket (...) VALUES (?, ...)
    RDS-->>API: Row Inserted
    API-->>Nginx: 201 Created { ticket }
    Nginx-->>Client: 201 Created

    Client->>Nginx: PUT /api/tickets/:ticketId (x-user-role: staff)
    Nginx->>API: Proxy PUT /api/tickets/:ticketId
    API->>RDS: UPDATE SupportTicket SET ... WHERE ticketId = ?
    RDS-->>API: Row Updated
    API-->>Nginx: 200 OK { ticket }
    Nginx-->>Client: 200 OK
```

---

## 4. Network Architecture and Security Controls

### 4.1. VPC and Subnet Segmentation
- **Public Subnet (Availability Zone 1):** Hosts the Amazon EC2 instance with a public IPv4 address and a route to the Internet Gateway (`0.0.0.0/0 -> IGW`). Placing the compute host in a public subnet permits direct inbound HTTP ingress and outbound Amazon ECR image pulls without provisioning a NAT Gateway.
- **Private Subnets (Availability Zones 1 and 2):** Combined into an Amazon RDS DB Subnet Group (`it-ticketing-private-db-subnets`) with no Internet Gateway route and `Publicly accessible` disabled. Database traffic traverses internal VPC routing exclusively.

### 4.2. Security Group Matrix

| Security Group | Target Resource | Inbound Rules | Outbound Rules | Security Control Objective |
| :--- | :--- | :--- | :--- | :--- |
| `it-ticketing-ec2-sg` | Amazon EC2 Instance | TCP `80` from `0.0.0.0/0`<br>TCP `22` from `<Administrator-IP>/32` | All outbound (`0.0.0.0/0`) for ECR pulls, OS updates, and VPC communication | Restricts public ingress exclusively to the Nginx reverse proxy, limits administrative SSH access to a single IP address, and prevents external access to application port `3000`. |
| `it-ticketing-rds-sg` | Amazon RDS MySQL Instance | TCP `3306` from `it-ticketing-ec2-sg` (Security Group reference) | Default outbound | Enforces source-restricted database access so only workloads attached to `it-ticketing-ec2-sg` can reach MySQL; all direct internet connections to port `3306` are dropped. |

### 4.3. Identity and Access Management (IAM)
- **EC2 Instance Profile (`it-ticketing-ec2-ecr-role`):** Attached directly to the EC2 instance with the AWS managed policy `AmazonEC2ContainerRegistryReadOnly`. The EC2 host retrieves short-lived credentials through the Instance Metadata Service (IMDSv2) to authenticate with Amazon ECR and execute `docker pull`, eliminating static AWS access keys on the server.
- **Image Publishing Access:** Container images are pushed to Amazon ECR using a dedicated least-privilege IAM identity rather than the AWS root account. No credentials or `.env` files are stored in version control.

### 4.4. Container and Application Hardening
- **Internal-Only API Exposure:** In [docker-compose.yml](../docker-compose.yml), the `backend` service declares `expose: ["3000"]` with no host port binding, runs under the non-root `node` user, and accepts traffic solely from the `frontend` container over the internal `ticketing-net` bridge network.
- **Automated Recovery and Dynamic DNS Resolution:** Both services define `restart: always`. In [frontend/nginx.conf](../frontend/nginx.conf), Nginx uses Docker's embedded DNS resolver (`127.0.0.11 valid=10s ipv6=off`) with a variable upstream reference so backend container restarts or IP reallocations recover automatically without manual reloads.
- **Parameterized Data Access:** All SQL statements use `mysql2` prepared statements (`db.execute` with `?` placeholders) combined with server-side schema validation and role-based update guards.

---

## 5. Architecture Selection Rationale and Trade-offs

### 5.1. Cloud Track Comparison

| Evaluation Criterion | Track A: Cloud VM (Bare-Metal EC2 + RDS) | Track B: Containers (EC2 + Docker/ECR + RDS) [Selected] | Track C: Serverless (API Gateway + Lambda + DynamoDB) |
| :--- | :--- | :--- | :--- |
| **Runtime Consistency** | Host-level Node.js and Nginx configuration is susceptible to environment drift. | Immutable Docker images stored in Amazon ECR guarantee consistent execution across development and deployment environments. | Fully managed execution environment coupled to serverless handler conventions. |
| **Database Alignment** | Relational schema maps directly to Amazon RDS for MySQL. | Relational schema (`SupportTicket` enums, multi-attribute filtering, timestamps) maps directly to Amazon RDS for MySQL. | Requires NoSQL access-pattern modeling and Global Secondary Indexes in DynamoDB for multi-field filtering. |
| **Service Isolation and Recovery** | Application services share the host operating system process space. | Dedicated frontend and backend containers isolated via a private bridge network with automated `restart: always` recovery. | Function-level isolation with automatic scaling managed by AWS. |
| **Operational Cost** | Free-Tier compatible (`t3.micro` + `db.t3.micro`). | Free-Tier compatible (`t3.micro` + `db.t3.micro` + 500 MB/month private ECR storage). | Pay-per-request pricing with minimal idle cost. |
| **Future Scalability** | Requires re-packaging before adopting container orchestration. | Container images can be migrated directly to Amazon ECS (Fargate) or Amazon EKS without application code changes. | Scales automatically per invocation, with higher platform coupling. |

### 5.2. Architectural Trade-offs and Production Roadmap
1. **Single Compute Instance vs. Load-Balanced Auto Scaling:** Deploying Docker Compose on a single `t3.micro` or `t2.micro` EC2 instance minimizes operational complexity and remains within AWS Free Tier limits, while introducing a single compute failure domain. Container crashes are mitigated by Docker's `restart: always` policy, and data durability is decoupled from compute via Amazon RDS. A production deployment would migrate the containers to Amazon ECS Fargate across multiple Availability Zones behind an Application Load Balancer (ALB).
2. **HTTP (:80) vs. TLS-Terminated HTTPS (:443):** Serving HTTP directly through Nginx avoids custom domain and load balancer costs for this evaluation environment. In production, TLS certificates provisioned via AWS Certificate Manager (ACM) on an ALB would encrypt traffic in transit and allow compute instances to reside entirely in private subnets.
3. **Single-AZ RDS vs. Multi-AZ RDS:** Amazon RDS is deployed inside a 2-AZ Private DB Subnet Group using a Single-AZ `db.t3.micro` instance to remain Free-Tier eligible. Enabling Multi-AZ deployment in production would provide synchronous standby replication and automated failover.
4. **Host-Local `.env` File vs. AWS Secrets Manager:** Database credentials are injected at runtime from a restricted `.env` file (`chmod 600`) outside version control. In production, storing database secrets in AWS Secrets Manager would enable centralized auditing and automated credential rotation.
