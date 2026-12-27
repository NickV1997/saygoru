import { Trans } from "@lingui/react/macro";
import { ArrowUpRight } from "lucide-react";
import { Link } from "react-router-dom";

export function WelcomePage() {
  return (
    <div className="saygoru-welcome" data-saygoru-surface="welcome">
      <header className="saygoru-mast">
        <span className="saygoru-wordmark">
          <img src="/favicon.png" alt="" />
          Saygoru Agent
        </span>
        <Link to="/sign-in">
          <Trans>Sign in</Trans> <ArrowUpRight size={16} />
        </Link>
      </header>
      <main className="saygoru-intro">
        <h1>
          The last agent
          <br />
          <em>you will use.</em>
        </h1>
        <p>
          Build a team of specialized agents. Give them a shared conversation, a terminal, and work
          to do.
        </p>
        <Link className="saygoru-enter" to="/sign-up">
          <Trans>Create your workspace</Trans>
          <ArrowUpRight size={18} />
        </Link>
      </main>
    </div>
  );
}
