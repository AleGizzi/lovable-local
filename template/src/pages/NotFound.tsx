import { Link } from "react-router-dom";

const NotFound = () => (
  <main className="flex min-h-screen flex-col items-center justify-center bg-background">
    <h1 className="text-6xl font-bold text-foreground">404</h1>
    <p className="mt-4 text-muted-foreground">This page does not exist.</p>
    <Link to="/" className="mt-6 text-primary underline underline-offset-4">
      Back home
    </Link>
  </main>
);

export default NotFound;
