import {PageHeader} from "@/components/layout/app-shell";
import {DoorAccessManager} from "@/components/tuya/door-access-manager";
export const dynamic="force-dynamic";
export default function DoorAccessPage(){
  return <><PageHeader title="Door Access" description="Manage temporary guest, cleaner and maintenance passcodes."/><DoorAccessManager/></>;
}
