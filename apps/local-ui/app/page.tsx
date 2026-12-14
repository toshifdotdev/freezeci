import { versionLimit } from '@freezeci/contracts/local-web/v1';
import { Compatibility } from '../src/compatibility';

// Only the numeric limit crosses the export boundary. The data-free page
// never decodes an investigation or needs the runtime schema compiler.
export default function Page() {
  return <Compatibility versionLimit={versionLimit} />;
}
