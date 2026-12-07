// Acceptance test helper for the desktop's .NET Framework runtime.
using System;
using System.Reflection;

internal static class CertificateProbe
{
    static int Main(string[] args)
    {
        try {
            var type = Assembly.LoadFrom(args[0]).GetType("LanCertificate", true);
            var method = type.GetMethod("Generate", BindingFlags.NonPublic | BindingFlags.Static);
            object[] values = { args[1], args[2], "", "" };
            var digest = (string)method.Invoke(null, values);
            // The parent test reads this pipe, uses the temporary credential, then deletes the file.
            Console.OutputEncoding = System.Text.Encoding.UTF8;
            Console.WriteLine(digest); Console.WriteLine(values[2]); Console.WriteLine(values[3]);
            return 0;
        } catch (Exception e) { Console.Error.WriteLine(e.GetBaseException().Message); return 1; }
    }
}
