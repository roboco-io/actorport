import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.Arrays;
import java.util.Base64;
import java.util.concurrent.TimeUnit;

// Each line carries the raw assignment and exact expected stdout and stderr.
class Check {
    public static void main(String[] args) throws Exception {
        var lines = new BufferedReader(new InputStreamReader(System.in));
        var decoder = Base64.getDecoder();
        int count = 0;
        for (String line; (line = lines.readLine()) != null;) {
            var fields = line.split(" ", -1);
            var output = decoder.decode(fields[1]);
            var error = decoder.decode(fields[2]);
            var worker = new ProcessBuilder(args[0], "--local").start();
            try {
                try (var input = worker.getOutputStream()) {
                    input.write(decoder.decode(fields[0]));
                }
                if (!worker.waitFor(5, TimeUnit.SECONDS)
                        || worker.exitValue() != (error.length == 0 ? 0 : 1)
                        || !Arrays.equals(output, worker.getInputStream().readAllBytes())
                        || !Arrays.equals(error, worker.getErrorStream().readAllBytes())) {
                    throw new AssertionError("counter vector " + (count + 1));
                }
                count++;
            } finally {
                worker.destroyForcibly();
            }
        }
        if (count == 0) throw new AssertionError("empty suite");
    }
}
