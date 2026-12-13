import ForgeReconciler, {
  Heading,
  Spinner,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  useProductContext,
} from '@forge/react';
import React from 'react';
import { DecisionsLineageTab } from './components/DecisionsLineageTab.js';
import { RosterTab } from './components/RosterTab.js';
import { TicketCreatorTab } from './components/TicketCreatorTab.js';

const App = () => {
  const ctx = useProductContext();
  const projectKey =
    ctx?.extension?.project?.key ?? (ctx as { platformContext?: { projectKey?: string } })?.platformContext?.projectKey;

  if (!projectKey) {
    return <Spinner label="Loading Jira project context…" />;
  }

  return (
    <>
      <Heading as="h1">Knox Decisions &amp; Roster</Heading>
      <Text>
        {`Decision memory, roster routing, and live Jira ticket creation for project ${projectKey}.`}
      </Text>

      <Tabs id="knox-project-tabs">
        <TabList>
          <Tab>Decisions &amp; Lineage</Tab>
          <Tab>Knox Roster</Tab>
          <Tab>Create &amp; Assign Ticket</Tab>
        </TabList>
        <TabPanel>
          <DecisionsLineageTab projectKey={projectKey} />
        </TabPanel>
        <TabPanel>
          <RosterTab projectKey={projectKey} />
        </TabPanel>
        <TabPanel>
          <TicketCreatorTab projectKey={projectKey} />
        </TabPanel>
      </Tabs>
    </>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);