import com.google.common.collect.ForwardingMap;
import java.util.HashMap;
import java.util.Map;

public final class StandardValuesOverride extends ForwardingMap<String, String> {
  private final Map<String, String> delegate = new HashMap<String, String>();
  protected Map<String, String> delegate() { return delegate; }

  public final class Values extends StandardValues {
    @Override public int size() { return delegate.size(); }
    @Override public boolean isEmpty() { return delegate.isEmpty(); }
    @Override public boolean contains(Object value) { return delegate.containsValue(value); }
    @Override public void clear() { delegate.clear(); }
  }

  public static void main(String[] args) { new StandardValuesOverride().new Values(); }
}
