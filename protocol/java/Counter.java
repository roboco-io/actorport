import java.io.DataInputStream;
import java.util.OptionalLong;

public class Counter {
    private static final long LIMIT = 9007199254740991L;

    static OptionalLong reduce(long state, long delta) {
        if (state < -LIMIT || state > LIMIT || delta < -LIMIT || delta > LIMIT) {
            throw new IllegalArgumentException("integer-1");
        }
        long total = state + delta;
        return total < -LIMIT || total > LIMIT ? OptionalLong.empty() : OptionalLong.of(total);
    }

    public static void main(String[] args) throws Exception {
        var in = new DataInputStream(System.in);
        long state = in.readLong();
        long delta = in.readLong();
        if (in.read() != -1) throw new IllegalArgumentException("trailing");
        var total = reduce(state, delta);
        if (total.isEmpty()) {
            System.out.print("null");
        } else {
            System.out.print("[[\"total\"," + total.getAsLong() + "],[\"change\"," + delta + "]]");
        }
    }
}
