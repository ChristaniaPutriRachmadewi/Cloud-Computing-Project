# System Architecture

This project deploys the IT Support Ticketing System on AWS under Track B (containerized services on Amazon EC2 backed by Amazon RDS for MySQL 8.4) in `ap-southeast-1`. The layout isolates public HTTP ingress, internal API execution, and private relational storage across separate network and security boundaries.

---

## As-Built Cloud Architecture

![As-built AWS cloud architecture](architecture.png)

## Request and Data Flow

![Request and data flow diagram](dataflow.png)

---

## Network and Security Design

### VPC and Subnet Isolation
The custom VPC (`it-ticketing-vpc`, `10.0.0.0/16`) spans two Availability Zones with one public subnet and two private subnets. The EC2 host sits in the public subnet with a route to the Internet Gateway (`0.0.0.0/0 -> IGW`), allowing direct HTTP ingress and outbound Amazon ECR pulls without a NAT Gateway.

The two private subnets have no route to the Internet Gateway and form the `it-ticketing-private-db-subnets` RDS subnet group. Amazon RDS is deployed with `Public access` disabled, so database traffic stays strictly on internal VPC routing.

### Security Groups

| Security Group | Attached Resource | Inbound Rules | Outbound Rules | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `it-ticketing-ec2-sg` | `it-ticketing-ec2` | TCP `80` from `0.0.0.0/0`; TCP `22` from admin IP (`/32`) | All outbound (`0.0.0.0/0`) | Exposes Nginx on port 80, restricts SSH to one IP, and blocks direct public traffic to port 3000. |
| `it-ticketing-rds-sg` | `it-ticketing-db` | TCP `3306` from `it-ticketing-ec2-sg` | Default outbound | Permits MySQL traffic only from the EC2 security group and drops all direct internet connections. |

### IAM Least Privilege
The EC2 instance uses an instance profile (`it-ticketing-ec2-ecr-role`) rather than static AWS access keys. During initial image publishing from EC2, `AmazonEC2ContainerRegistryPowerUser` is attached temporarily and then replaced with `AmazonEC2ContainerRegistryReadOnly` for normal operation. Docker authenticates to ECR through short-lived IMDSv2 credentials.

### Container and Application Controls
In [docker-compose.yml](../docker-compose.yml), the `backend` container uses `expose: ["3000"]` with no host port mapping and runs as the non-root `node` user. Only the `frontend` Nginx container reaches it over the `ticketing-net` Docker bridge network.

Both containers run with `restart: always`. In [frontend/nginx.conf](../frontend/nginx.conf), Nginx uses Docker's embedded DNS resolver (`127.0.0.11 valid=10s ipv6=off`) with a variable upstream (`$backend_upstream`), so backend container restarts or IP changes recover without manual reloads. All database queries use `mysql2` v3 prepared statements (`?` placeholders) over TLS (`DB_SSL=true`), paired with server-side validation and role checks (`x-user-role`).

---

## Track Selection Rationale

| Criterion | Track A: Bare-Metal EC2 + RDS | Track B: EC2 + Docker/ECR + RDS (Selected) | Track C: API Gateway + Lambda + DynamoDB |
| :--- | :--- | :--- | :--- |
| Runtime consistency | Host-level Node.js and Nginx installs can drift across machines. | Versioned Docker images in ECR run identically in local and EC2 environments. | Managed runtime coupled to serverless handler patterns. |
| Data model fit | Direct match for relational MySQL schema. | Direct match for the relational `SupportTicket` schema, enums, multi-field filters, and timestamps. | Requires NoSQL access-pattern design and secondary indexes for flexible ticket filtering. |
| Isolation and recovery | Services share the host OS environment. | Separate frontend/backend containers on a private Docker bridge with `restart: always` recovery. | Function-level isolation and automatic scaling managed by AWS. |
| Cost profile | Low micro-instance cost (`t3.micro` + `db.t3.micro`). | Low micro-instance cost (`t3.micro` + `db.t3.micro` + ECR storage at $0.10/GB-month; free same-region pulls). | Pay-per-request pricing with low idle cost. |
| Migration path | Needs containerization before using managed orchestrators. | Existing ECR images move directly to Amazon ECS Fargate or EKS without code changes. | Tied more closely to AWS serverless services. |

Track B was chosen because the ticketing data model fits MySQL naturally while Docker and ECR keep local and cloud runtimes identical and isolate the API behind Nginx.

---

## Trade-offs and Production Improvements

1. **Single EC2 host vs. load-balanced ECS Fargate:** Running Docker Compose on one `t3.micro` keeps cost and setup low, at the expense of a single compute failure domain. Container crashes recover automatically via `restart: always` and state lives in RDS. Moving to Amazon ECS Fargate across two Availability Zones behind an Application Load Balancer would remove the single-host bottleneck.
2. **HTTP (:80) vs. HTTPS (:443):** Serving HTTP directly on EC2 avoids custom domain and ALB hourly costs for this project scope. In production, terminating TLS on an ALB with AWS Certificate Manager would encrypt external browser traffic and allow compute tasks to move into private subnets.
3. **EC2-to-RDS TLS (`DB_SSL=true`) vs. CA pinning:** Backend connections use `mysql2` v3 with `DB_SSL=true` to encrypt VPC database traffic in transit at no extra cost. A stricter production setup would enable full CA verification (`rejectUnauthorized: true`) against the AWS RDS global CA bundle alongside a custom parameter group enforcing `require_secure_transport=ON`.
4. **Single-AZ RDS (MySQL 8.4) vs. Multi-AZ RDS:** Using Single-AZ `db.t3.micro` / `db.t4g.micro` with MySQL 8.4 avoids both Multi-AZ standby fees and MySQL 8.0 Extended Support surcharges. Production workloads would enable Multi-AZ failover and automated backup retention.
5. **Host `.env` vs. AWS Secrets Manager:** Credentials are stored outside Git in a `chmod 600` `.env` file on EC2. Production deployments would move secrets into AWS Secrets Manager for centralized auditing and rotation.
