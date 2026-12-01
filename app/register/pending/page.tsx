import { getAppSettings } from "@/lib/app-settings";
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card";
import { BrandEyebrow } from "@/components/brand-eyebrow";
import { AuthHeroPhoto } from "@/components/auth-hero-photo";

export default async function RegistrationPendingPage() {
  const settings = await getAppSettings();

  return (
    <main className="flex min-h-screen">
      <AuthHeroPhoto photoUrl={settings.heroPhotoUrl} />
      <div className="flex flex-1 items-center justify-center bg-background px-4 py-12">
        <div className="w-full max-w-sm">
          <div className="mb-8 text-center">
            <BrandEyebrow />
            <h1 className="font-display mt-1 text-3xl font-semibold">Thanks for registering</h1>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Waiting for approval</CardTitle>
              <CardDescription>
                An admin needs to approve your registration before you can log in.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-muted-foreground">
                Once you&apos;re approved, choose your name on the login page and enter the PIN you
                just set. There&apos;s no need to register again — a second registration just
                creates a duplicate for the admins to sort out.
              </p>
            </CardContent>
          </Card>

          <p className="mt-6 text-center text-sm text-muted-foreground">
            <a href="/login" className="font-medium text-primary underline underline-offset-2">
              Go to login
            </a>
          </p>
        </div>
      </div>
    </main>
  );
}
