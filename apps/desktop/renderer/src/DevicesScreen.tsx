import { DevicesPanel, Page, type AccountClient } from '@clipply/ui';

// The preload bridge already has the AccountClient shape.
const desktopAccount: AccountClient = window.clipply.account;

export function DevicesScreen() {
  return (
    <Page title="Devices">
      <DevicesPanel account={desktopAccount} />
    </Page>
  );
}
