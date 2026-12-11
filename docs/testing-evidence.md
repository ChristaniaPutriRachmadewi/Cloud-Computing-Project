# Testing and Verification Report

This report summarizes the post-deployment verification results for the Containerized IT Support Ticketing System deployed on AWS (`ap-southeast-1`).

## Test Environment

| Parameter | Value |
| :--- | :--- |
| Test Date | 2026-12-11 |
| AWS Region | `ap-southeast-1` (Asia Pacific - Singapore) |
| Compute Host | Amazon EC2 `t3.micro` (Ubuntu 24.04 LTS, Docker Compose) |
| Container Registry | Private Amazon ECR (`it-ticketing-backend:v1`, `it-ticketing-frontend:v1`) |
| Database | Amazon RDS MySQL 8.4 (`db.t3.micro` / `db.t4g.micro`, Private DB Subnet Group) |

## Overall Results Summary

| Test Category | Scope Verified | Status |
| :--- | :--- | :--- |
| Functionality | REST CRUD endpoints, query filters, status lifecycle, live `/health`, and web UI workflows | **PASS** |
| Data Persistence | Ticket durability in Amazon RDS across full container and Docker network teardown (`down` / `up`) | **PASS** |
| Security | Port 3000 external isolation, private RDS networking, RBAC `403` enforcement, and Git secret hygiene | **PASS** |
| Failure and Recovery | Automatic backend container recovery via `restart: always` after `SIGKILL` process crash | **PASS** |

---

## 1. Functionality Testing (PASS)

All 13 automated checks in [scripts/test-api.sh](../scripts/test-api.sh) passed against the deployed public endpoint (`http://54.179.14.165`). The API created tickets with UUID v4 identifiers (`ticketId=f458c0bb-03f0-4a60-bdc0-9b83a927064f`) and normalized priority (`High`), returned filtered and single-ticket queries (`HTTP 200`), handled IT support assignment and resolution updates (`HTTP 200`), blocked cancellation of `RESOLVED` tickets (`HTTP 400`), supported requester ticket closure (`HTTP 200`), and executed soft deletion to `CANCELLED` (`HTTP 200`).

![Automated API functionality and RBAC test results](evidence/04-api-and-rbac-tests.png)

Direct probing of `GET /health` through the Nginx reverse proxy (`nginx/1.31.11`) returned `HTTP/1.1 200 OK` with `"status":"OK"` and `"database":"connected"`, confirming end-to-end connectivity from Nginx to the internal Express container and Amazon RDS MySQL 8.4.

![Live GET /health response through Nginx](evidence/05-health-endpoint.png)

Web UI verification confirmed both role-based interfaces functioned against the live backend, including real-time queue counters, the live health status indicator, ticket creation and filtering in the Requester view, technician assignment and status/resolution management in the IT Support Staff view, and ticket lifecycle updates (`RESOLVED`, `CLOSED`, `CANCELLED`).

![Requester portal showing ticket submission, filters, resolution note, and live health status](evidence/01-requester-view.png)

![IT Support Staff portal showing full queue filters and Manage Ticket panel](evidence/02-staff-view.png)

![Manage Ticket inspector controls for technician assignment, priority, status, and resolution notes](evidence/03-ticket-lifecycle.png)

---

## 2. Data Persistence Testing (PASS)

Executed via [scripts/test-recovery.sh](../scripts/test-recovery.sh), a probe ticket (`e08bce4a-6d10-4c76-bc27-765254dbc40e`) was created through the API, after which both running containers (`ticketing-frontend`, `ticketing-backend`) and the Docker bridge network (`cloud-computing-project_ticketing-net`) were completely removed with `docker compose down` and recreated with `docker compose up -d`. Following container recreation, `/health` returned `HTTP 200` and retrieving `e08bce4a-6d10-4c76-bc27-765254dbc40e` succeeded without data loss, verifying that ticket records persist independently in Amazon RDS.

*(Captured together with failure recovery in Section 4 below.)*

---

## 3. Security Testing (PASS)

| Security Check | Observed Result | Status |
| :--- | :--- | :--- |
| Backend port 3000 isolation | External request to `http://54.179.14.165:3000/health` timed out after `5005 ms` (`curl: (28)`). Port `3000` is unexposed on both the Docker host (`expose` only) and `it-ticketing-ec2-sg`. | **PASS** |
| Role-Based Access Control (RBAC) | Three negative checks in [scripts/test-api.sh](../scripts/test-api.sh) returned `HTTP 403 Forbidden` when `x-user-role: requester` attempted to assign a technician, change priority, or resolve a ticket. | **PASS** |
| Database and IAM isolation | RDS MySQL 8.4 runs with `Public access` disabled inside `it-ticketing-private-db-subnets`, `it-ticketing-rds-sg` allows TCP `3306` exclusively from `it-ticketing-ec2-sg`, DB traffic uses TLS (`DB_SSL=true`), and EC2 authenticates to ECR via `it-ticketing-ec2-ecr-role` (`AmazonEC2ContainerRegistryReadOnly`). | **PASS** |
| Repository secret hygiene | Git history and tracked source scans confirmed zero `.env`, `.pem`, `.key`, or AWS secret credentials in the repository. | **PASS** |

![External request to backend port 3000 timing out after 5005 ms](evidence/07-port-3000-timeout.png)

---

## 4. Failure and Recovery Testing (PASS)

In Step 4 of [scripts/test-recovery.sh](../scripts/test-recovery.sh), an abrupt backend crash was simulated by sending `SIGKILL` to the `ticketing-backend` host process (`PID 13224`). Docker's `restart: always` policy restarted the container automatically (`Up 2 seconds`), Nginx re-resolved the restarted backend via Docker's embedded DNS resolver, `GET /health` returned `HTTP 200` on the first check, and the existing probe ticket (`e08bce4a-6d10-4c76-bc27-765254dbc40e`) remained intact in Amazon RDS.

![Automated data persistence and SIGKILL backend crash recovery test results](evidence/06-persistence-and-recovery.png)
