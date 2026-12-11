# Demo Video Script (Target: 4 Minutes)

**Format:** Screen recording with clear voiceover (3 to 5 minutes total).  
**Before recording:**
1. Open four browser tabs in advance:
   - Tab 1: Live application (`http://<EC2-PUBLIC-IP>`)
   - Tab 2: AWS EC2 Console (instance summary + Security tab)
   - Tab 3: AWS ECR Console (both private repositories)
   - Tab 4: AWS RDS Console (database connectivity, subnet group, and Security Group)
2. Have an SSH terminal connected to EC2 ready (optional quick `docker ps` + `curl /health` check).
3. Ensure no `.env` file contents or AWS secret keys are visible on screen.

---

## Scene 1: Introduction & System Overview (0:00 to 0:35)

**On Screen:** Live application at `http://<EC2-PUBLIC-IP>` (Requester view) showing the green `API and DB Connected` status in the header.

**Talking Points:**
- "Hi, I am `[Your Name]`, and this is my AWS Cloud Computing individual project: a Containerized IT Support Ticketing System built on Track B using Docker containers on Amazon EC2, private Amazon ECR repositories, and Amazon RDS for MySQL."
- "Notice the live health indicator in the top right. It calls `/health` through Nginx to our Express backend, which runs a real `SELECT 1` query against Amazon RDS and confirms the database is connected."

---

## Scene 2: Live Application Demo (0:35 to 2:00)

**On Screen:** Tab 1 (Live App).

**Actions & Talking Points:**
1. **Requester Workflow (0:35 to 1:05):**
   - Fill out **Submit a Support Ticket** (e.g., ID `STU001`, Name, Title `"Campus VPN drops in Lab 3"`, Category `Network`, Priority `High`) and click **Submit Support Ticket**.
   - Point out the newly generated UUID, `OPEN` status, `High` priority badge, and updated queue counters.
   - Enter `STU001` in **My Requester ID** to show filtered ticket tracking (`GET /api/tickets?requesterId=STU001`).
2. **IT Support Staff Workflow (1:05 to 1:40):**
   - Click **IT Support Staff** in the role switcher.
   - Click **Manage Ticket** on the new ticket.
   - Enter technician name `tech-01` in **Assigned Technician** and click **Save Ticket Updates**. Point out the automatic transition from `OPEN` to `ASSIGNED`.
   - Change **Status** to `RESOLVED`, enter a **Resolution Note** (`"Reset VPN client profile and updated lab firewall rule"`), and click **Save Ticket Updates**. Highlight the displayed resolution box and auto-recorded `Resolved` timestamp.
3. **Requester Confirmation & Soft Delete (1:40 to 2:00):**
   - Switch back to **Requester** view and click **Confirm Resolution & Close** to move the ticket to `CLOSED` with a `Closed` timestamp.
   - Briefly show **Cancel Ticket** on an open ticket (or explain the soft-delete behavior setting status to `CANCELLED` while blocking cancellation on `RESOLVED`/`CLOSED` tickets).

---

## Scene 3: AWS Console Walkthrough (2:00 to 3:15)

**On Screen:** Switch across AWS Console tabs.

**Actions & Talking Points:**
1. **Amazon EC2 (Tab 2, 2:00 to 2:25):**
   - Show the running `t3.micro`/`t2.micro` instance in the **Public Subnet**.
   - Click the **Security** tab: highlight the attached **IAM Role (`it-ticketing-ec2-ecr-role`)** used for keyless ECR image pulls, and show the **EC2 Security Group** allowing only HTTP port `80` publicly and SSH port `22` restricted to your IP (port `3000` is NOT exposed).
2. **Amazon ECR (Tab 3, 2:25 to 2:40):**
   - Show the two private repositories (`it-ticketing-backend` and `it-ticketing-frontend`) with tagged container images pulled by Docker Compose on EC2.
3. **Amazon RDS & Network Isolation (Tab 4, 2:40 to 3:15):**
   - Show the MySQL `db.t3.micro` instance under **Connectivity & security**:
     - `Publicly accessible: No`
     - Placed in the **2-AZ Private DB Subnet Group**
     - Attached to the **RDS Security Group**, whose only inbound rule permits **TCP port 3306 strictly from the EC2 Security Group**.
   - *(Optional 10-second terminal glance)* Show `docker ps` on EC2 confirming both containers (`ticketing-frontend` and `ticketing-backend`) running with `healthy` status and `restart: always`.

---

## Scene 4: Architecture Rationale, Trade-offs & Testing Summary (3:15 to 4:15)

**On Screen:** Briefly show the architecture diagram in `README.md` or `docs/architecture.md`.

**Talking Points:**
- **Why Track B (Containers + RDS):** "I chose Track B over Track A (bare-metal VM) because Docker and ECR guarantee identical runtime behavior between local development and EC2, isolate the Nginx frontend from the Express API on an internal bridge network, and make future migration to ECS Fargate straightforward. Compared to Track C (Serverless + DynamoDB), Amazon RDS MySQL is a cleaner fit for our relational `SupportTicket` schema with enums, multi-field filtering, and timestamps."
- **Testing & Trade-offs:** "I verified all four test categories documented in `docs/testing-evidence.md`: full CRUD and RBAC checks, RDS data persistence across `docker compose down` and `up`, network security confirming ports 3000 and 3306 are unreachable from the internet, and automatic crash recovery after `docker kill`."
- **Production Improvements:** "To keep this within AWS Free Tier, I used a single EC2 instance over HTTP and a Single-AZ RDS instance. For production scale, I would add an Application Load Balancer with ACM HTTPS, run the containers on ECS Fargate across multiple AZs, enable Multi-AZ RDS, and store database credentials in AWS Secrets Manager."
- "Thank you for watching!"

---

## Post-Recording Checklist
- [ ] Upload video (YouTube Unlisted or Google Drive "Anyone with the link can view") and test opening the link in an incognito browser window.
- [ ] Confirm your Git repository is public and includes updated `docs/testing-evidence.md` screenshots/logs.
- [ ] Follow the **Resource Cleanup** steps in `README.md` immediately so your personal AWS account incurs no ongoing charges.
