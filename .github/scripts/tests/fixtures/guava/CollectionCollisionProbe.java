import com.google.common.collect.HashBiMap;
import com.google.common.collect.LinkedHashMultimap;
import java.util.ArrayList;
import java.util.List;

public final class CollectionCollisionProbe {
  static final class Collision {
    final int id;
    Collision(int id) { this.id = id; }
    @Override public int hashCode() { return 7; }
    @Override public boolean equals(Object other) { return other instanceof Collision && ((Collision) other).id == id; }
  }
  public static void main(String[] args) {
    final int count = 2500;
    HashBiMap<Collision, Collision> map = HashBiMap.create();
    LinkedHashMultimap<Collision, Collision> multimap = LinkedHashMultimap.create();
    Collision key = new Collision(-1);
    List<Collision> values = new ArrayList<Collision>();
    long start = System.nanoTime();
    for (int i = 0; i < count; i++) {
      Collision k = new Collision(i), v = new Collision(i + count);
      map.put(k, v);
      multimap.put(key, v);
      values.add(v);
    }
    long elapsedMs = (System.nanoTime() - start) / 1000000L;
    if (elapsedMs > 10000L) throw new AssertionError("bounded collision workload exceeded 10s: " + elapsedMs + "ms");
    if (map.size() != count || map.get(new Collision(17)).id != count + 17) throw new AssertionError("HashBiMap lookup/size");
    if (map.inverse().get(new Collision(count + 17)).id != 17) throw new AssertionError("HashBiMap inverse");
    if (multimap.size() != count || multimap.get(key).size() != count || !multimap.containsEntry(key, values.get(count - 1))) throw new AssertionError("LinkedHashMultimap membership/size");
    if (multimap.get(key).iterator().next() != values.get(0)) throw new AssertionError("LinkedHashMultimap insertion order");
    multimap.remove(key, values.get(0));
    if (multimap.containsEntry(key, values.get(0)) || multimap.size() != count - 1) throw new AssertionError("LinkedHashMultimap removal");
    map.clear(); multimap.clear();
    if (!map.isEmpty() || !multimap.isEmpty()) throw new AssertionError("clear semantics");
    System.out.println("PASS collision collections count=" + count + " elapsedMs=" + elapsedMs);
  }
}
