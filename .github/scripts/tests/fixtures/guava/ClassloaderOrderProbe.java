import java.net.URL;
import java.net.URLClassLoader;
import java.util.Arrays;

public final class ClassloaderOrderProbe {
  static int count;
  static void visit(String[] values, int at) throws Exception {
    if (at == values.length) {
      URL[] urls = new URL[values.length];
      for (int i = 0; i < values.length; i++) urls[i] = new java.io.File(values[i]).toURI().toURL();
      try (URLClassLoader loader = new URLClassLoader(urls, ClassLoader.getPlatformClassLoader())) {
        Class<?> type = Class.forName("com.google.common.collect.HashBiMap", true, loader);
        String location = new java.io.File(type.getProtectionDomain().getCodeSource().getLocation().toURI()).getCanonicalPath();
        if (!location.equals(new java.io.File(values[0]).getCanonicalPath())) throw new AssertionError("wrong Guava source: " + location + " expected " + values[0]);
        Object map = type.getMethod("create").invoke(null);
        if (((Integer) type.getMethod("size").invoke(map)).intValue() != 0) throw new AssertionError("HashBiMap load failed");
        count++;
      }
      return;
    }
    for (int i = at; i < values.length; i++) {
      String tmp = values[at]; values[at] = values[i]; values[i] = tmp;
      visit(values, at + 1);
      tmp = values[at]; values[at] = values[i]; values[i] = tmp;
    }
  }
  public static void main(String[] args) throws Exception {
    visit(Arrays.copyOf(args, args.length), 0);
    if (count != 120) throw new AssertionError("expected 120 load orders, got " + count);
    System.out.println("PASS classload orders=" + count);
  }
}
