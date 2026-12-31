import type { Metadata, Route } from "next";
import { KirealContracts } from "@/components/docs/addresses";
import { Outside, Prose, TextPage } from "@/components/docs/text-page";
import { TextTable } from "@/components/docs/text-table";
import { PageLink } from "@/components/site/page-link";
import { ButtonLink } from "@/components/ui/button";
import { Facts, Section } from "@/components/ui/section";
import { dayText } from "@/lib/format";
import { PROOF, SECOND_ENGINE } from "@/lib/second-engine";
import { site } from "@/lib/site";
import { verdict } from "@/lib/verdict";

export const metadata: Metadata = {
  title: "Security",
  description:
    "Who controls Kireal's contracts, how every report is checked, what Kireal relies on, and how to report a vulnerability.",
  alternates: { canonical: "/security" },
};

const inRepo = (path: string) => `${site.repoUrl}/blob/main/${path}`;

export default function Page() {
  return (
    <TextPage
      title="Security"
      lead="Who controls the contracts, how the numbers are checked, and what can still go wrong. The links lead to the evidence."
    >
      <Section title="Who controls the contracts" id="who-controls-the-contracts">
        <p className="max-w-[25em] font-medium text-22 sm:text-30">
          Nobody. They have no owner, no pause and no upgrade.
        </p>
        <div className="mt-5">
          <Prose>
            <p>
              The account that puts them on the chain has no more rights in them than you do. Kireal can't take locked
              tokens, hold them back or send them somewhere else.
            </p>
            <p>
              It also means that nobody can repair them. If somebody finds a problem in the locks contract, Kireal can't
              switch it off. We'd publish what we know, and link straight to the release of every affected lock. We can
              also stop offering new locks on this site, while everything about existing ones goes on, above all their
              releases.
            </p>
          </Prose>
        </div>
      </Section>
      <Section title="What the locks contract can do" id="what-the-locks-contract-can-do">
        <Prose>
          <p>
            KirealLocks is the only one of the three contracts that holds tokens. This is what people can do with it:
          </p>
        </Prose>
        <TextTable>
          <thead>
            <tr>
              <th>Action</th>
              <th>Who</th>
              <th>How it works</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Create a lock</td>
              <td>Anyone</td>
              <td>The tokens move into the contract right away</td>
            </tr>
            <tr>
              <td>Release what has vested</td>
              <td>Anyone</td>
              <td>The tokens always go to the beneficiary</td>
            </tr>
            <tr>
              <td>Change the beneficiary</td>
              <td>The beneficiary, if the lock allows it</td>
              <td>In two steps: the beneficiary offers the lock, and the new address accepts it</td>
            </tr>
            <tr>
              <td>Cancel a lock, speed it up or change its schedule</td>
              <td>Nobody</td>
              <td>Not even whoever created it</td>
            </tr>
          </tbody>
        </TextTable>
        <div className="mt-5">
          <Prose>
            <p>
              <PageLink href="/docs/locks" className="link">
                Locks
              </PageLink>{" "}
              explains schedules, limits, and which tokens don't work.
            </p>
          </Prose>
        </div>
      </Section>
      <Section title="How a report is checked" id="how-a-report-is-checked">
        <Checks />
      </Section>
      <Section title="What we rely on" id="what-we-rely-on">
        <Prose>
          <p>Reports and locks are only as good as what they depend on:</p>
        </Prose>
        <TextTable>
          <thead>
            <tr>
              <th>What</th>
              <th>Why it matters</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>The nodes that we ask</td>
              <td>
                They tell Kireal what's on the chain. If both sources gave the same wrong answer, a report would be
                wrong too. The list of a token's Uniswap v4 pools comes from one source only, and once a day Kireal
                compares it with the other one. Until then, a pool could be missing.
              </td>
            </tr>
            <tr>
              <td>The network's sequencer</td>
              <td>
                It puts transactions into blocks and gives each block its time. While it's down, trades, locks and
                releases have to wait.
              </td>
            </tr>
            <tr>
              <td>Uniswap's contracts</td>
              <td>
                Tokens are sold in them. Kireal repeats their math and asks their quoter, so a report would repeat their
                mistakes.
              </td>
            </tr>
            <tr>
              <td>Each token's own contract</td>
              <td>
                Kireal doesn't check what it does. It can tax, limit or block transfers, and that includes tokens in a
                lock.
              </td>
            </tr>
            <tr>
              <td>The code of our locks contract</td>
              <td>
                Nobody can change it, so a mistake in it would stay. In{" "}
                <Outside href={inRepo("reports/run-1/S3.md")}>our tests</Outside>, 51,200 random actions didn't break
                its rules. That makes a mistake less likely, but doesn't rule it out.
              </td>
            </tr>
          </tbody>
        </TextTable>
      </Section>
      <Section title="What a report can't tell you" id="what-a-report-cant-tell-you">
        <Prose>
          <p>
            Kireal reads pools, not the token's own rules. A token can still tax, limit or block transfers. New buyers,
            other exchanges and gas aren't included.
          </p>
          <p>In more detail, a report doesn't say:</p>
          <ul>
            <li>
              <strong className="font-medium">Whether you can sell.</strong> A token's contract can refuse a transfer or
              keep a part of it.
            </li>
            <li>
              <strong className="font-medium">What happens next.</strong> A report is about one block. Others may sell
              before you, and the pools can change at any time.
            </li>
            <li>
              <strong className="font-medium">What other places pay.</strong> Uniswap v2, launchpads and other exchanges
              aren't part of the numbers.
            </li>
            <li>
              <strong className="font-medium">What a hook will do.</strong> Some pools run a program that can change a
              sale, and it can act differently later.
            </li>
            <li>
              <strong className="font-medium">Whether to buy or sell.</strong> A report is information, not advice.
            </li>
          </ul>
        </Prose>
      </Section>
      <Section title="Contracts" id="contracts">
        <KirealContracts />
        <div className="mt-5">
          <Prose>
            <p>
              The code of the contracts, both engines, the API and this site is{" "}
              <Outside href={site.repoUrl}>on GitHub</Outside>.{" "}
              <PageLink href={"/docs/contracts" as Route} className="link">
                Contracts and addresses
              </PageLink>{" "}
              lists every function.
            </p>
          </Prose>
        </div>
      </Section>
      <Section title="Report a vulnerability" id="report-a-vulnerability">
        <Prose>
          <p>
            Please tell us privately on GitHub, so that nobody can use the problem before it's dealt with. You need a
            GitHub account for that. We aim to send a first answer within 72 hours. There's no paid reward program.
          </p>
          <p>
            A report whose numbers differ from Uniswap's contracts at the same block counts too, even if it's by a
            single unit. Please include the report's hash.
          </p>
        </Prose>
        <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
          <ButtonLink
            href={`${site.repoUrl}/security/advisories/new` as Route}
            target="_blank"
            rel="noreferrer"
            variant="primary"
          >
            Report a vulnerability
          </ButtonLink>
          <a
            href={inRepo("SECURITY.md")}
            target="_blank"
            rel="noreferrer"
            className="link inline-flex min-h-11 items-center"
          >
            What to include
          </a>
        </div>
      </Section>
    </TextPage>
  );
}

/** Everything that is claimed about the engines comes from the file that their tests wrote. */
function Checks() {
  const { level, version, testedAt, provedAt, sourceCommit, engineSha256, properties } = verdict;
  const day = (time: string) => dayText(Date.parse(time) / 1_000);
  const proved = properties.filter(({ status }) => status === "proved").length;
  return (
    <>
      <Facts
        items={[
          [
            "Two sources",
            "Two separate providers of chain data are read at the same block. If they don't say the same, nothing is published. If the second one doesn't answer in time, the report says that it was read from one source.",
          ],
          [
            "Two engines",
            "Two programs that share no code compute every sale. Nothing is published unless both write the same result, byte for byte. The first one also runs in your browser.",
          ],
          [
            "Uniswap's quoter",
            <>
              This contract by Uniswap says what a sale would pay. It's asked about each pool's part of every sale, at
              the same block. If it gives another amount, the report stays public and says so.{" "}
              <PageLink href={"/docs/hooked-pools" as Route} className="link">
                Hooked pools
              </PageLink>{" "}
              are priced by the quoter alone, and only if a trial sale gets the same amount.
            </>,
          ],
          [
            "You",
            <>
              Every report comes with all of its inputs, so anyone can{" "}
              <PageLink href={"/docs/recompute" as Route} className="link">
                compute it again
              </PageLink>
              .
            </>,
          ],
        ]}
      />
      <h3 className="measure mt-10 font-medium text-17">{SECOND_ENGINE[level]}</h3>
      <div className="mt-2">
        <Prose>
          <p>
            Tested means that a computer tried many cases and found none where the statement is wrong. Proved means that
            it's shown for every possible case.{" "}
            {proved === 0
              ? "So far, everything in this table is tested and nothing is proved."
              : `In this table, ${proved} of ${properties.length} statements are proved.`}
          </p>
        </Prose>
      </div>
      <TextTable>
        <thead>
          <tr>
            <th>What holds</th>
            <th>Result</th>
            <th>How it was checked</th>
          </tr>
        </thead>
        <tbody>
          {properties.map(({ id, statement, status, evidence }) => (
            <tr key={id}>
              <td>{statement}</td>
              <td>{PROOF[status]}</td>
              <td>
                <span className="block first-letter:uppercase">{evidence}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </TextTable>
      <div className="mt-8">
        <Facts
          items={[
            [
              "Release",
              <Outside key="version" href={`${site.repoUrl}/releases/tag/engine-v${version}`} alone>
                Version {version}
              </Outside>,
            ],
            ["Tested on", day(testedAt)],
            provedAt !== null && ["Proved on", day(provedAt)],
            [
              "Built from",
              <Outside key="commit" href={`${site.repoUrl}/tree/${sourceCommit}/engine`} alone>
                <span className="break-all font-mono text-13">{sourceCommit}</span>
              </Outside>,
            ],
            [
              "SHA-256 of the program",
              <span key="hash" className="break-all font-mono text-13">
                {engineSha256}
              </span>,
            ],
          ]}
        />
      </div>
      <div className="mt-5">
        <Prose>
          <p>
            The results of all tests are in the repository: of{" "}
            <Outside href={inRepo("reports/run-1/S2.md")}>the first engine</Outside>, of{" "}
            <Outside href={inRepo("reports/run-1/S3.md")}>the contracts</Outside> and of{" "}
            <Outside href={inRepo("reports/run-1/S4.md")}>the second engine</Outside>.
          </p>
        </Prose>
      </div>
    </>
  );
}
