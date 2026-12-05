import Link from "next/link";
import type { Metadata } from "next";
import styles from "../public-page.module.css";

export const metadata: Metadata = {
  title: "Privacy policy",
  description: "How Priority handles account, Canvas, study, and AI data.",
};

export default function PrivacyPage() {
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <Link className={styles.wordmark} href="/" aria-label="Priority home">
          PRIORITY
        </Link>
        <nav aria-label="Resources">
          <Link href="/help">Help</Link>
          <Link href="/privacy" aria-current="page">Privacy</Link>
        </nav>
      </header>

      <main id="main-content" className={styles.content} tabIndex={-1}>
        <article>
          <p className={styles.eyebrow}>Your data, plainly explained</p>
          <h1 className={styles.title}>Privacy policy</h1>
          <p className={styles.updated}>Last updated December 4, 2026</p>
          <p className={styles.intro}>
            Priority is an NJIT capstone project that helps students organize Canvas assignments and understand
            grades. This page describes how the current website handles information. The services used to host a
            particular deployment may have their own terms and retention practices.
          </p>

          <section className={styles.section} aria-labelledby="data-heading">
            <h2 id="data-heading">What Priority stores</h2>
            <ul>
              <li>
                <strong>Account details:</strong> your email address and an internal account identifier. Supabase
                Auth handles your password; Priority does not store password material.
              </li>
              <li>
                <strong>Canvas data:</strong> your Canvas host, access token, optional calendar-feed URL, current
                courses, assignment details, due dates, grades, and grade setup information that Priority needs
                to sync and calculate your grades.
              </li>
              <li>
                <strong>Syllabus and study data:</strong> extracted syllabus text, saved grade plans, assignment
                plans, your Today hours setting, and the done/skip actions you make in the study list.
              </li>
              <li>
                <strong>Settings and notifications:</strong> reminder preferences and the browser or device
                subscription details needed to deliver push notifications.
              </li>
              <li>
                <strong>Usage records:</strong> study-list actions may include the displayed and server rank;
                feature-use events record the event name, client, account, and time for product study and
                reliability. AI question logs can include your question, answer, and source references.
              </li>
            </ul>
          </section>

          <section className={styles.section} aria-labelledby="use-heading">
            <h2 id="use-heading">How information is used and shared</h2>
            <p>
              Priority uses synced Canvas information to rank upcoming work, calculate grades, and send reminders
              you enable. Your Canvas access token and optional calendar-feed URL are encrypted with AES-256-GCM
              before storage. The server uses them to connect to Canvas; the access token is not sent back to
              your browser.
            </p>
            <p>
              When you use an AI feature, Priority sends the relevant request and context to the AI provider
              configured for that deployment. Depending on the feature, that context can include a question,
              course and assignment details, or extracted syllabus text. Provider practices vary; review the
              configured provider&apos;s terms and privacy policy. Do not include information you do not want
              processed by that provider.
            </p>
            <p>
              Account and application data are processed by the services configured for the deployment, including
              Supabase Auth, the application database, Canvas, the AI provider when used, and push-notification
              services when enabled. Each service has its own privacy and retention practices.
            </p>
          </section>

          <section className={styles.section} aria-labelledby="local-heading">
            <h2 id="local-heading">Your browser and device</h2>
            <p>
              The website keeps your sign-in session and preferences such as theme, grade visibility, Today hours,
              and the notification prompt dismissal in browser storage. Push notifications also use a browser
              subscription. Keep your device private and sign out when you are finished, especially on a shared
              computer.
            </p>
          </section>

          <section className={styles.section} aria-labelledby="retention-heading">
            <h2 id="retention-heading">Retention and deletion</h2>
            <p>
              Priority keeps account-linked data while your account exists. You can delete your account from
              Settings after confirming your password. This removes the application account and its related
              records and requests deletion of the linked Supabase Auth account. Infrastructure backups and
              third-party services may retain data according to their own policies.
            </p>
            <p>
              You can also revoke a Canvas token in Canvas&apos;s approved integrations. Revoking it stops future
              access but does not by itself delete information already imported into Priority.
            </p>
          </section>

          <section className={styles.section} aria-labelledby="contact-heading">
            <h2 id="contact-heading">Questions or data requests</h2>
            <p>
              Contact the project maintainer at{" "}
              <a href="mailto:sarmedkhan2099@gmail.com">sarmedkhan2099@gmail.com</a>.
            </p>
          </section>

          <div className={styles.actions}>
            <Link href="/">Back to Priority</Link>
            <Link href="/help">How Priority works</Link>
          </div>
        </article>
      </main>

      <footer className={styles.footer}>
        <nav aria-label="Resources">
          <Link href="/help">Help</Link>
          <Link href="/privacy">Privacy</Link>
        </nav>
      </footer>
    </div>
  );
}
