import { useParams } from "react-router-dom";
import { JobDetail } from "../components/JobDetail";

export function JobPage() {
  const { id } = useParams();
  return <div className="narrow"><JobDetail id={id!} full /></div>;
}
