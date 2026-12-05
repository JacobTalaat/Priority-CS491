import Link from "next/link";
import type { Metadata } from "next";
import styles from "../public-page.module.css";

export const metadata: Metadata = {
  title: "How Priority works",
  description: "Learn how Priority ranks work, calculates grades, and connects to Canvas.",
};

export default function HelpPage() {
  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <Link className={styles.wordmark} href="/" aria-label="Priority home">
          PRIORITY
        </Link>
        <nav aria-label="Resources">
          <Link href="/help" aria-current="page">Help</Link>
          <Link href="/privacy">Privacy</Link>
        </nav>
      </header>

      <main id="main-content" className={styles.content} tabIndex={-1}>
        <article>
          <p className={styles.eyebrow}>A short guide</p>
          <h1 className={styles.title}>How Priority works</h1>
          <p className={styles.intro}>
            Priority turns your current Canvas work into a ranked list, then shows how grades and
            study plans can help you decide what to do next.
          </p>

          <section className={styles.section} aria-labelledby="ranking-heading">
            <h2 id="ranking-heading">How the Today list is ranked</h2>
            <p>
              Priority first groups work by due day in New York time: overdue and due-today work comes
              first, then later due days, with assignments that have no due date last. Within the same
              day, assignments with a known grade share are ordered by grade impact per estimated hour.
            </p>
            <p>
              A saved plan supplies the hour estimate; without one, Priority assumes one hour. Work
              already graded, submitted, excused, marked done, or skipped for today is left off. Overdue
              items remain on the list for up to seven days. The order is a guide, not a promise about
              how much time an assignment will take.
            </p>
          </section>

          <section className={styles.section} aria-labelledby="grading-heading">
            <h2 id="grading-heading">Which grading rules are supported</h2>
            <p>
              Priority calculates a points-based grade when there is no usable confirmed category setup.
              With confirmed category weights, it calculates a weighted grade from the assignments
              mapped to those categories. Only graded work counts; a graded zero counts, and extra
              credit can take a grade above 100%.
            </p>
            <p>
              The syllabus reader flags rules Priority cannot calculate, such as dropped-lowest scores,
              replacement exams, curves, bonus caps, attendance penalties, and separate late policies. When
              a flagged rule is in the confirmed setup, Priority reports the grade as unsupported instead of
              presenting a misleading number. Check your syllabus and Canvas for the official grade.
            </p>
            <p>
              See the{" "}
              <a href="https://github.com/JacobTalaat/Priority-CS491/blob/main/docs/grading-rules.md">
                detailed grading rules
              </a>{" "}
              for edge cases.
            </p>
          </section>

          <section className={styles.section} aria-labelledby="token-heading">
            <h2 id="token-heading">How to get a Canvas token</h2>
            <ol>
              <li>In your school&apos;s Canvas, open Account, then Settings.</li>
              <li>Under Approved Integrations, choose Add New Access Token.</li>
              <li>Name it Priority, choose an expiration date, and generate the token.</li>
              <li>Copy it while Canvas shows it, then paste it into Priority under Settings → Canvas.</li>
            </ol>
            <p>
              Keep the token private. You can revoke it later in Canvas under Approved Integrations.
              For screenshots and connection troubleshooting, see the{" "}
              <Link href="/settings/canvas-token-guide">Canvas token guide</Link>.
            </p>
          </section>

          <div className={styles.actions}>
            <Link href="/">Back to Priority</Link>
            <Link href="/privacy">Read the privacy policy</Link>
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
