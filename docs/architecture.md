# System Architecture Documentation: Containerized IT Support Ticketing System

## 1. Overview

This document specifies the as-built cloud architecture for the Containerized IT Support Ticketing System deployed on Amazon Web Services (AWS) under Track B (Containers with Managed Relational Database). The design separates public web ingress, internal application logic, and private relational persistence across isolated network tiers using least-privilege security groups and Identity and Access Management (IAM) roles.

---

## 2. As-Built Cloud Architecture Diagram

![alt text](architecture.png)

---

## 3. Request and Data Flow

![alt text](dataflow.png)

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
| **Operational Cost** | Low-cost micro sizing (`t3.micro` + `db.t3.micro`). | Low-cost micro sizing (`t3.micro` + `db.t3.micro` + minimal private ECR storage at $0.10/GB-month; free same-region pulls). | Pay-per-request pricing with minimal idle cost. |
| **Future Scalability** | Requires re-packaging before adopting container orchestration. | Container images can be migrated directly to Amazon ECS (Fargate) or Amazon EKS without application code changes. | Scales automatically per invocation, with higher platform coupling. |

### 5.2. Architectural Trade-offs and Production Roadmap
1. **Single Compute Instance vs. Load-Balanced Auto Scaling:** Deploying Docker Compose on a single `t3.micro` EC2 instance minimizes operational complexity and evaluation cost, while introducing a single compute failure domain. Container crashes are mitigated by Docker's `restart: always` policy, and data durability is decoupled from compute via Amazon RDS. A production deployment would migrate the containers to Amazon ECS Fargate across multiple Availability Zones behind an Application Load Balancer (ALB).
2. **Client-to-EC2 HTTP (:80) vs. TLS-Terminated HTTPS (:443):** Serving HTTP directly through Nginx on EC2 is an intentional cost and complexity trade-off for this evaluation environment, avoiding custom domain registration and Application Load Balancer (ALB) hourly charges. In production, placing an ALB with AWS Certificate Manager (ACM) TLS termination in front of private compute targets encrypts all external client traffic in transit and removes EC2 from public subnets.
3. **EC2-to-RDS Encryption in Transit (`DB_SSL=true`):** Backend database connections use `mysql2` v3 (natively compatible with MySQL 8.4 `caching_sha2_password`) with `DB_SSL=true` to encrypt EC2-to-RDS traffic over TLS within the private VPC at no additional cost. For strict production compliance, full certificate verification (`rejectUnauthorized: true`) pinned against the AWS RDS global CA bundle plus a custom RDS parameter group with `require_secure_transport=ON` would be enforced.
4. **Single-AZ RDS vs. Multi-AZ RDS:** Amazon RDS (MySQL 8.4) is deployed inside a 2-AZ Private DB Subnet Group using a Single-AZ `db.t3.micro` instance to control evaluation costs while avoiding MySQL 8.0 Extended Support surcharges. Enabling Multi-AZ deployment in production would provide synchronous standby replication and automated failover.
5. **Host-Local `.env` File vs. AWS Secrets Manager:** Database credentials are injected at runtime from a restricted `.env` file (`chmod 600`) outside version control. In production, storing database secrets in AWS Secrets Manager would enable centralized auditing and automated credential rotation.
