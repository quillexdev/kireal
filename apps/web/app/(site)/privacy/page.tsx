import type { Metadata } from "next";
import { Outside, Prose, TextPage } from "@/components/docs/text-page";
import { PageLink } from "@/components/site/page-link";
import { Section } from "@/components/ui/section";
import { site } from "@/lib/site";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What Kireal and its providers see when you use this site, what your browser keeps, and what is public.",
  alternates: { canonical: "/privacy" },
};

const nodeHost = new URL(site.rpcUrl).host;

export default function Page() {
  return (
    <TextPage
      title="Privacy"
      lead="Kireal has no accounts, no ads and no trackers, and it doesn't sell data. Here is what's left. Last changed on 23 December 2026."
    >
      <Section title="What our servers see" id="what-our-servers-see">
        <Prose>
          <p>
            Every request contains your IP address, because the answer has to find its way back to you. Two companies
            run our servers and can see it: Vercel for this site, and Railway for the API and the database.
          </p>
          <p>
            Both can keep it in their logs, together with the time and the web address that was requested. Such a web
            address contains what you search for, the tokens, reports and locks that you open, and the address of your
            account if you look for your own locks. How long these logs exist is up to the two companies.
          </p>
          <p>
            Kireal's API writes a log of its own. For each request, it has the time, the path, the result and how long
            it took. The path can contain the address of a token, the hash of a report or the number of a lock. If
            something fails on our side, the log also says what it was, and that can contain what you asked for. Your IP
            address isn't in it.
          </p>
          <p>
            The API also counts how many requests come from each IP address, so that nobody can overload it. These
            counts are only kept in memory, and are dropped about a minute later.
          </p>
        </Prose>
      </Section>
      <Section title="Reports and searches" id="reports-and-searches">
        <Prose>
          <p>
            When you ask for a report, Kireal stores and publishes the report, and not who asked for it. If a report
            fails, the token and the reason are kept for 30 days.
          </p>
          <p>
            If the network has a block explorer, our server also sends the words that you search for there, because it
            knows more tokens. The explorer doesn't learn who is searching.
          </p>
        </Prose>
      </Section>
      <Section title="What stays in your browser" id="what-stays-in-your-browser">
        <Prose>
          <ul>
            <li>
              <strong className="font-medium">Your theme.</strong> If you choose Light or Dark, a cookie called{" "}
              <code className="font-mono text-[0.9em]">theme</code> remembers it for a year, and your browser sends it
              to this site with every page. If you choose System, the cookie is deleted.
            </li>
            <li>
              <strong className="font-medium">Your wallet.</strong> If you connect one, your browser remembers which one
              it was, with the address of your account. These entries start with{" "}
              <code className="font-mono text-[0.9em]">wagmi</code> and don't leave your browser. When you disconnect,
              the address is removed.
            </li>
            <li>
              <strong className="font-medium">What you enter in the labs or for new locks.</strong> It's part of the
              page's address, behind the #, so that you can share it. Browsers don't send that part to any server.
            </li>
            <li>
              <strong className="font-medium">Files that you open.</strong> Snapshots and lists of locks are read in
              your browser and aren't uploaded.
            </li>
          </ul>
          <p>There are no other cookies. This site also loads nothing from other companies, such as fonts or ads.</p>
        </Prose>
      </Section>
      <Section title="Wallets and nodes" id="wallets-and-nodes">
        <Prose>
          <p>
            If you connect a wallet, this site sees the address of your account. It sends it to Kireal's API to find
            your locks, and the API uses it for nothing else.
          </p>
          <p>
            Your browser then also talks to a node of the network, at {nodeHost}. The same happens when you try a
            formula in the Math explorer, and when you check a file or the inputs of a report on the page{" "}
            <PageLink href="/verify" className="link">
              Verify
            </PageLink>
            . Whoever runs the node sees your IP address and what your browser asks for.
          </p>
          <p>
            On Verify, you can also enter a node of your own choice. Then whoever runs that one sees the same. This site
            sends the address that you enter nowhere else, and forgets it when you leave the page.
          </p>
          <p>The company that makes your wallet has its own rules about your data.</p>
        </Prose>
      </Section>
      <Section title="What's public" id="whats-public">
        <Prose>
          <p>
            Everything that you send to the chain is public and stays there: locks with all of their addresses,
            releases, and anchors. Nobody can delete it, and Kireal can't either.
          </p>
          <p>
            Kireal copies locks and anchors from the chain and shows them here. It keeps these copies and all reports.
          </p>
        </Prose>
      </Section>
      <Section title="Other sites" id="other-sites">
        <Prose>
          <p>
            Some links lead to other sites, such as GitHub{site.explorerUrl ? " or the block explorer" : ""}. They only
            learn about you once you open them, and then their own rules apply.
          </p>
        </Prose>
      </Section>
      <Section title="Your questions" id="your-questions">
        <Prose>
          <p>
            Kireal doesn't know who you are. So there's usually nothing about you that we could look up, correct or
            delete.
          </p>
          <p>
            If you have a question, <Outside href={`${site.repoUrl}/issues`}>open an issue on GitHub</Outside>. Issues
            are public, so please leave out anything private.
          </p>
          <p>
            If this page changes, the new version appears here with a new date. All earlier versions stay{" "}
            <Outside href={`${site.repoUrl}/commits/main/apps/web/app/(site)/privacy/page.tsx`}>
              in the repository
            </Outside>
            .
          </p>
        </Prose>
      </Section>
    </TextPage>
  );
}
