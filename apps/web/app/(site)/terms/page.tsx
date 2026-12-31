import type { Metadata, Route } from "next";
import { Outside, Prose, TextPage } from "@/components/docs/text-page";
import { PageLink } from "@/components/site/page-link";
import { Section } from "@/components/ui/section";
import { networkName, site } from "@/lib/site";

export const metadata: Metadata = {
  title: "Terms",
  description: "What Kireal does and doesn't do, what can go wrong, and what you may not use it for.",
  alternates: { canonical: "/terms" },
};

export default function Page() {
  return (
    <TextPage
      title="Terms"
      lead="What you can expect from Kireal, and what you can't. Last changed on 23 December 2026."
    >
      <Section title="What Kireal does" id="what-kireal-does">
        <Prose>
          <p>
            Kireal is a website, an API and three contracts on {networkName}. It works out what a token's Uniswap pools
            would pay for it, and it lets people lock tokens on a schedule.
          </p>
          <p>
            It's free, and there are no accounts. For transactions, the network charges its own fee, which is called
            gas.
          </p>
          <p>By using Kireal, you agree to these terms. If you don't agree with them, please don't use it.</p>
        </Prose>
      </Section>
      <Section title="Reports are information" id="reports-are-information">
        <Prose>
          <p>
            A report is computed from public data about one moment. It isn't advice to buy, sell or keep anything, and
            it doesn't rate a token.
          </p>
          <p>
            Nobody has to pay you the amount in a report. Pools change all the time, and a token's own rules can make a
            sale more expensive or impossible.{" "}
            <PageLink href="/security#what-a-report-cant-tell-you" className="link">
              What a report can't tell you
            </PageLink>{" "}
            is part of these terms.
          </p>
          <p>What you do with the numbers is your own decision, and so are its results.</p>
        </Prose>
      </Section>
      <Section title="Locks can't be undone" id="locks-cant-be-undone">
        <Prose>
          <p>
            Nobody can cancel a lock, change it or speed it up. That includes whoever created it, and it includes
            Kireal.
          </p>
          <p>
            If you lock the wrong amount, or choose the wrong address or the wrong dates, we can't help you to get the
            tokens back. Check everything before you confirm.
          </p>
        </Prose>
      </Section>
      <Section title="Your wallet" id="your-wallet">
        <Prose>
          <p>
            You send every transaction yourself, from your own wallet. Kireal never has your keys and never asks for
            them.
          </p>
          <p>Once a transaction is on the chain, it can't be taken back, and neither can its gas.</p>
        </Prose>
      </Section>
      <Section title="What can go wrong" id="what-can-go-wrong">
        <Prose>
          <ul>
            <li>The contracts can have mistakes that nobody has found yet. Nobody can stop or repair them.</li>
            <li>The network can be slow or stop, and then you can't release tokens for a while.</li>
            <li>
              A token can lose its value. Its issuer may be able to freeze it, change it or take it back, even while
              it's locked.
            </li>
            <li>A report can be wrong, for example because our sources gave us wrong data.</li>
          </ul>
          <p>
            Only lock tokens that you could do without.{" "}
            <PageLink href="/security#what-we-rely-on" className="link">
              What we rely on
            </PageLink>{" "}
            says more about these risks.
          </p>
        </Prose>
      </Section>
      <Section title="What you may not do" id="what-you-may-not-do">
        <Prose>
          <p>You may not use Kireal to break the law. You also may not:</p>
          <ul>
            <li>deceive others, for example with a changed report that you pass off as one of Kireal's,</li>
            <li>attack or overload Kireal, or get around its limits,</li>
            <li>use Kireal where the law doesn't allow you to.</li>
          </ul>
          <p>You're responsible for knowing the rules that apply to you.</p>
        </Prose>
      </Section>
      <Section title="Changes and interruptions" id="changes-and-interruptions">
        <Prose>
          <p>
            Kireal can change, be interrupted or stop at any time. If we end Kireal on purpose, we'll say so on this
            site at least 60 days before. We can also block visitors who harm it or break these terms.
          </p>
          <p>
            Locks don't depend on this website. They stay on the chain, and anyone can release what has vested. The docs
            explain{" "}
            <PageLink href={"/docs/contracts#release-a-lock-without-this-site" as Route} className="link">
              how that works without this site
            </PageLink>
            .
          </p>
        </Prose>
      </Section>
      <Section title="No promises" id="no-promises">
        <Prose>
          <p>
            You get Kireal for free and as it is. We don't promise that it's always there, complete or free of mistakes.
          </p>
          <p>
            As far as the law allows, the people behind Kireal aren't liable for losses that come from using it, from
            not being able to use it, or from relying on a report. Rights that the law gives you and that nobody can
            take away stay as they are.
          </p>
        </Prose>
      </Section>
      <Section title="Code and names" id="code-and-names">
        <Prose>
          <p>
            Kireal's own code is <Outside href={site.repoUrl}>open</Outside> and under the MIT license. You can share
            reports and their numbers freely.
          </p>
          <p>
            Robinhood, Uniswap and the names of tokens belong to their owners. Kireal is an independent project and
            isn't affiliated with them.
          </p>
        </Prose>
      </Section>
      <Section title="Changes to these terms" id="changes-to-these-terms">
        <Prose>
          <p>
            If these terms change, the new ones appear here with a new date. All earlier versions stay{" "}
            <Outside href={`${site.repoUrl}/commits/main/apps/web/app/(site)/terms/page.tsx`}>
              in the repository
            </Outside>
            .
          </p>
        </Prose>
      </Section>
      <Section title="Contact" id="contact">
        <Prose>
          <p>
            If you have a question, <Outside href={`${site.repoUrl}/issues`}>open an issue on GitHub</Outside>. If
            something could put tokens at risk,{" "}
            <PageLink href="/security#report-a-vulnerability" className="link">
              tell us privately
            </PageLink>
            .
          </p>
        </Prose>
      </Section>
    </TextPage>
  );
}
