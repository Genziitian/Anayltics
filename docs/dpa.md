# Data processing agreement (template)

Use this when GI Tracker processes personal data on behalf of someone else. Two common cases:

- You run GI Tracker for a client's website. You are the processor and the client is the controller.
- A company hosts GI Tracker for you (for example a managed server). They are the processor and you are the
  controller.

Fill in the parts in [brackets]. The template follows India's DPDP Act, 2023, where the controller is called the
"Data Fiduciary" and the processor the "Data Processor", and Article 28 of the EU GDPR. It is a starting point,
not legal advice.

---

**This Data Processing Agreement** is made on [date] between:

- **[Controller name]**, [address] (the "**Controller**", a Data Fiduciary under the DPDP Act), and
- **[Processor name]**, [address] (the "**Processor**").

It forms part of the agreement between them dated [date] (the "**Main Agreement**") for web analytics services
using GI Tracker (the "**Service**").

### 1. What is processed

| | |
|---|---|
| **Purpose** | Measuring visits to, and purchases on, the Controller's websites and apps: [domains] |
| **Data subjects** | Visitors to those websites and apps, and the Controller's customers |
| **Personal data** | Pages viewed, referring website and campaign tags, approximate location (country, region, city) derived from the IP address, browser, operating system and device type, a random visitor id (or, in cookieless mode, a daily salted hash), and events the Controller chooses to send. For signed-in users and buyers: user id, name, email address and phone number, and payment amounts, dates and order ids from the Controller's payment providers. |
| **Not collected** | IP addresses are not stored. No advertising ids, no special category / sensitive personal data. |
| **Duration** | For the term of the Main Agreement, and the retention period in section 6 |

### 2. The Processor's obligations

The Processor will:

1. process the personal data only on the Controller's documented instructions, including this agreement and the
   settings the Controller chooses in the Service, unless the law requires otherwise. If so, it will tell the
   Controller first, unless the law forbids it;
2. make sure everyone authorised to process the data is bound by confidentiality;
3. keep the security measures in section 4 in place;
4. use sub-processors only as set out in section 5;
5. help the Controller answer requests from data subjects to access, correct or erase their data, and meet its
   obligations on security, breach notification and impact assessments, as far as the Service allows;
6. delete or return all personal data when the Main Agreement ends, as the Controller chooses, unless the law
   requires keeping it;
7. give the Controller the information needed to show that this agreement is being followed, and allow reasonable
   audits with [30] days' notice, at most once a year unless there has been a breach.

### 3. Personal data breaches

The Processor will tell the Controller without undue delay, and within **[24] hours** of becoming aware, of any
breach affecting the Controller's personal data. The notice will say what happened, which data and roughly how
many people are affected, the likely consequences, and what has been done about it. This lets the Controller
inform the Data Protection Board of India and affected people as the DPDP Act and its Rules require, and its
supervisory authority within 72 hours under the GDPR.

### 4. Security measures

- Data is encrypted in transit (HTTPS/TLS). The database is not reachable from the internet [and is encrypted at
  rest by the hosting provider].
- The dashboard requires a password. Repeated failed sign-ins are rate-limited and blocked, and sessions can be
  signed out everywhere.
- Payment-provider secrets and webhook signatures are verified, and secrets are never sent to the browser.
- Personal details in page addresses are removed in the browser before they are sent. IP addresses are used only
  to derive the approximate location, and are not stored.
- Available on request: cookieless mode, masking of buyer emails and phones, and a data retention period.
- Access to production systems is limited to [named roles].

### 5. Sub-processors

The Controller authorises these sub-processors:

| Sub-processor | Purpose | Location |
|---|---|---|
| [Render Inc.] | Hosting of the application and database | [Singapore] |
| [Resend] | Sending alert and report emails (only if configured) | [United States] |
| [Anthropic PBC] | Answering "Ask AI" questions about aggregate statistics (only if configured; it receives statistics through read-only tools, not raw visitor records) | [United States] |

The Processor will give [30] days' notice of any new sub-processor, and the Controller may object on reasonable
grounds. The Processor stays responsible for its sub-processors.

### 6. Retention

Visit data is kept for **[N months]**, set in the Service's Privacy settings. Payment records are kept for
**[the period the Controller's tax law requires]**. Database backups are overwritten within [N] days.

### 7. International transfers

Where personal data leaves India, it goes only to countries not restricted by the Central Government under section
16 of the DPDP Act. For data from the EU/EEA or UK, the parties agree to the EU Standard Contractual Clauses
(Module [2 or 3]) and the UK Addendum, which are incorporated by reference.

### 8. Liability and term

Liability under this agreement follows the Main Agreement. This agreement lasts as long as the Processor processes
personal data for the Controller. If it conflicts with the Main Agreement on data protection, this agreement wins.

---

| For the Controller | For the Processor |
|---|---|
| Name: | Name: |
| Title: | Title: |
| Signature: | Signature: |
| Date: | Date: |
